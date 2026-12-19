/**
 * [PORT win#972 → mac 2026-11-29] LIVE-VIEW TOKEN CAP — the lens budget.
 *
 * Windows measured the defect live: glm-5.3 is registered at a 1M window, so
 * projectForTurn() spent the FULL ACO budget as the live view. A one-line
 * turn ("reply IVAN-OK") carried 491,045 input tokens / 29.6s of transcript.
 *
 * Contract (lens change, NOT a memory change):
 *   - DEFAULT_LIVE_VIEW_MAX_TOKENS = 60000 caps the live view.
 *   - A trivial turn (short user text) tightens the cap to 40000 ([w1222]).
 *   - YOY_LIVE_VIEW_MAX_TOKENS env override.
 *   - Applied to the LIVE VIEW ONLY: the archive stays append-only and
 *     complete; tiers / memory_search / compaction are untouched.
 *   - A smaller real budget is always respected (cap never inflates).
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
const fs = require("fs");
const os = require("os");
const path = require("path");

const live = require("../../runtime/sdk/live-history-projection");
const hp = require("../../runtime/sdk/history-projection");

const DEFAULT_LIVE_VIEW_MAX_TOKENS = 60000;
const TRIVIAL_TURN_CAP = 40000;

function makeHistory(n, chars) {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({
      role: i % 2 === 0 ? "user" : "assistant",
      timestamp: 1_700_000_000_000 + i * 1000,
      content: `#${i} ` + "x".repeat(chars),
    });
  }
  return out;
}

// 12,000 turns x 500 chars — big enough that an uncapped 1M budget projects
// far beyond the cap (topic tier has no record cap, so it scales with history).
const BIG_HISTORY = makeHistory(12000, 500);

describe("[win#972 port] live-view token cap — projectForTurn", () => {
  let tmp;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lvcap-"));
    process.env.YOY_HISTORY_PROJECTION = "on";
    delete process.env.YOY_LIVE_VIEW_MAX_TOKENS;
  });
  afterEach(() => {
    delete process.env.YOY_HISTORY_PROJECTION;
    delete process.env.YOY_LIVE_VIEW_MAX_TOKENS;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("T1: 1M budget + long history — live view capped at DEFAULT (60K)", () => {
    const view = live.projectForTurn({
      dataDir: tmp,
      topicContext: { id: "CAP" },
      budgetTokens: 1_000_000,
      liveMessages: BIG_HISTORY,
      turnText: "please summarise the entire project history and every decision made so far",
    });
    expect(view).toBeTruthy();
    expect(view.totals.spent).toBeLessThanOrEqual(DEFAULT_LIVE_VIEW_MAX_TOKENS);
    // telemetry honesty: the reported budget is the applied (capped) lens
    expect(view.totals.budget).toBeLessThanOrEqual(DEFAULT_LIVE_VIEW_MAX_TOKENS);
  });

  it("T2: 1M budget + trivial one-line turn — tightened to 40K", () => {
    const view = live.projectForTurn({
      dataDir: tmp,
      topicContext: { id: "CAP" },
      budgetTokens: 1_000_000,
      liveMessages: BIG_HISTORY,
      turnText: "reply IVAN-OK",
    });
    expect(view).toBeTruthy();
    expect(view.totals.spent).toBeLessThanOrEqual(TRIVIAL_TURN_CAP);
  });

  // [w1222 2026-12-19] Boss directive: a CONTINUATION command is not a trivial
  // ack — it must keep the full 60K lens (the agent needs the task context).
  it("T2b: 'Please continue' keeps the normal 60K lens (not trivial)", () => {
    for (const turnText of ["Please continue", "continue", "繼續", "go ahead", "照跑"]) {
      const view = live.projectForTurn({
        dataDir: tmp,
        topicContext: { id: "CAP" },
        budgetTokens: 1_000_000,
        liveMessages: BIG_HISTORY,
        turnText,
      });
      expect(view).toBeTruthy();
      expect(view.totals.budget).toBe(DEFAULT_LIVE_VIEW_MAX_TOKENS);
    }
  });

  it("T3: YOY_LIVE_VIEW_MAX_TOKENS env override is honoured", () => {
    process.env.YOY_LIVE_VIEW_MAX_TOKENS = "100000";
    const view = live.projectForTurn({
      dataDir: tmp,
      topicContext: { id: "CAP" },
      budgetTokens: 1_000_000,
      liveMessages: BIG_HISTORY,
      turnText: "please summarise the entire project history and every decision made so far",
    });
    expect(view).toBeTruthy();
    expect(view.totals.spent).toBeLessThanOrEqual(100000);
    expect(view.totals.budget).toBe(100000);
  });

  it("T4: a smaller real budget is never inflated by the cap", () => {
    const view = live.projectForTurn({
      dataDir: tmp,
      topicContext: { id: "CAP" },
      budgetTokens: 5_000,
      liveMessages: BIG_HISTORY,
      turnText: "please summarise the entire project history and every decision made so far",
    });
    expect(view).toBeTruthy();
    expect(view.totals.budget).toBeLessThanOrEqual(5_000);
    expect(view.totals.spent).toBeLessThanOrEqual(5_000);
  });

  it("T5: a normal turn still gets a USABLE view (newest turn readable)", () => {
    const view = live.projectForTurn({
      dataDir: tmp,
      topicContext: { id: "CAP" },
      budgetTokens: 1_000_000,
      liveMessages: BIG_HISTORY,
      turnText: "please summarise the entire project history and every decision made so far",
    });
    expect(view).toBeTruthy();
    expect(view.messages.length).toBeGreaterThan(0);
    // the newest turns must be present and readable — a cap that empties the
    // view would trade a latency bug for an amnesia bug
    const newest = view.messages[view.messages.length - 1];
    expect(newest).toBeTruthy();
    expect(String(newest.text).length).toBeGreaterThan(0);
    const joined = view.messages.map((m) => m.text).join("\n");
    expect(joined).toContain("#11999");
  });

  it("T6: the ARCHIVE stays append-only and complete (lens change, not memory change)", () => {
    const messages = makeHistory(300, 200);
    const r1 = live.archiveAndBuildCard({ dataDir: tmp, topicContext: { id: "ARC" }, messages });
    expect(r1.archived).toBe(true);
    // now project with the tightest possible lens over the same topic
    const view = live.projectForTurn({
      dataDir: tmp,
      topicContext: { id: "ARC" },
      budgetTokens: 1_000_000,
      liveMessages: messages,
      turnText: "ok",
    });
    expect(view).toBeTruthy();
    expect(view.totals.spent).toBeLessThanOrEqual(TRIVIAL_TURN_CAP);
    // archive on disk still holds every record, unchanged by any cap
    const rows = hp.readArchive(path.join(tmp, "topics"), "ARC");
    expect(rows.length).toBe(300);
  });

  it("T7: no turnText (legacy caller) — default cap still applies", () => {
    const view = live.projectForTurn({
      dataDir: tmp,
      topicContext: { id: "CAP" },
      budgetTokens: 1_000_000,
      liveMessages: BIG_HISTORY,
    });
    expect(view).toBeTruthy();
    expect(view.totals.spent).toBeLessThanOrEqual(DEFAULT_LIVE_VIEW_MAX_TOKENS);
  });
});
