// [re-anchor 2026-12-21] CTX-V3 W1-2: graduated-summarizer.js touched (measured tok/msg zone sizing, PR #5320) — pin re-verified, assertions unchanged.
/**
 * [V6 P2 2026-11-09] B4 fold must be OFF while archive-first projection is ON.
 *
 * Verified bug this locks down:
 *   PR #1577's merge message said archive-first "replaces destructive B4
 *   write-back (flag-guarded)" — but no flag guard existed. Both ran in the
 *   same turn: originals were archived AND topics/<id>/history.json was
 *   overwritten. Data survived on disk, yet the live turn still forgot, so
 *   shrinking the context window and growing it back did NOT restore memory
 *   (Boss's Q5). This test fails if the guard is ever removed.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
/* vitest globals: describe/it/expect/beforeEach/afterEach are injected */

const { runGsCompression } = require("../../runtime/sdk/gs-history-compression");
const { GraduatedSummarizer } = require("../../runtime/sdk/graduated-summarizer");
const paths = require("../../runtime/paths");

const TOPIC_ID = "t-b4-guard";

function makeHistory(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({
      role: i % 2 === 0 ? "user" : "assistant",
      content: `message ${i} ` + "detail ".repeat(60),
      ts: 1_700_000_000_000 + i * 1000,
    });
  }
  return out;
}

function makeAgent(dataDir) {
  return {
    dataDir,
    config: { contextProfile: "balanced" },
    // 200K so the adaptive zones actually produce non-full tiers and B4 has
    // something to fold. On a 1M window everything stays FULL and the guard
    // would be untestable (foldedCount would be 0 for both cases).
    _contextWindow: 200_000,
    _scm: { graduatedSummarizer: new GraduatedSummarizer() },
    _getTokenBudget: async () => null,
  };
}

describe("V6 P2 — B4 fold is gated by the projection flag", () => {
  let dataDir;
  let histFile;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-b4guard-"));
    const topicsRoot = paths.getPath("topics", dataDir);
    const topicDir = path.join(topicsRoot, TOPIC_ID);
    fs.mkdirSync(topicDir, { recursive: true });
    histFile = path.join(topicDir, "history.json");
    fs.writeFileSync(histFile, JSON.stringify(makeHistory(1200)), "utf8");
  });

  afterEach(() => {
    delete process.env.YOY_HISTORY_PROJECTION;
    try {
      fs.rmSync(dataDir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  });

  it("projection ON: history.json is byte-identical after compression (no destructive fold)", async () => {
    process.env.YOY_HISTORY_PROJECTION = "on";
    const before = fs.readFileSync(histFile, "utf8");

    await runGsCompression(makeAgent(dataDir), {
      cleanHistory: makeHistory(1200),
      acoResult: { needsReset: false, maxHistoryChars: 5_000_000 },
      freshSession: false,
      topicContext: { id: TOPIC_ID },
      _stageT: {},
    });

    const after = fs.readFileSync(histFile, "utf8");
    expect(after).toBe(before);
    // ...and the originals were still preserved by the archive layer.
    const archive = path.join(path.dirname(histFile), "archive.jsonl");
    expect(fs.existsSync(archive)).toBe(true);
    expect(fs.readFileSync(archive, "utf8").trim().split("\n").length).toBe(1200);
  });

  it("projection OFF: legacy fold still runs (flag is a real switch, not a delete)", async () => {
    process.env.YOY_HISTORY_PROJECTION = "off";
    const before = fs.readFileSync(histFile, "utf8");

    await runGsCompression(makeAgent(dataDir), {
      cleanHistory: makeHistory(1200),
      acoResult: { needsReset: false, maxHistoryChars: 5_000_000 },
      freshSession: false,
      topicContext: { id: TOPIC_ID },
      _stageT: {},
    });

    const after = fs.readFileSync(histFile, "utf8");
    expect(after).not.toBe(before);
    expect(after.length).toBeLessThan(before.length);
  });
});
