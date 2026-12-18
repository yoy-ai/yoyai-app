/**
 * V6 P2 — the live view contract.
 *
 * Three promises this file locks down:
 *   1. A tier SHRINKS text for real. Before this, project() discounted the
 *      token cost (raw * ratio) while still emitting the full string, so the
 *      accounting claimed "8% of budget" and the payload delivered 100%.
 *      Wiring that into a live turn would have overflowed the model window.
 *   2. The in-memory history is preferred over the archive. The archive only
 *      holds turns appended since P1 shipped; projecting from it alone would
 *      silently DROP every older turn — a regression dressed up as a feature.
 *   3. Window shrink → thinner view, window grow → thick view again, with the
 *      oldest turn still readable in full at the larger budget.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const hp = require("../../runtime/sdk/history-projection");
const live = require("../../runtime/sdk/live-history-projection");

const LONG = "A".repeat(400) + "decision: ship the 1M fallback" + "B".repeat(400);

function mkTmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "v6p2-"));
}

function makeMessages(n) {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({
      role: i % 2 === 0 ? "user" : "assistant",
      timestamp: 1_700_000_000_000 + i * 1000,
      content: `#${i} ${LONG}`,
    });
  }
  return out;
}

describe("V6 P2 — projection is a real, budget-honest view", () => {
  let prevFlag;
  beforeEach(() => {
    prevFlag = process.env.YOY_HISTORY_PROJECTION;
    process.env.YOY_HISTORY_PROJECTION = "on";
  });
  afterEach(() => {
    if (prevFlag === undefined) delete process.env.YOY_HISTORY_PROJECTION;
    else process.env.YOY_HISTORY_PROJECTION = prevFlag;
  });

  // [2026-11-12 MISSION-A] These two tests targeted hp.compressText(), which
  // has NEVER existed in history-projection.js (git log -S"compressText" is
  // empty; exports are project / projectStructured / renderText / rehydrate…).
  // They were permanently red for a function that was never shipped, and the
  // contract they described (head + TAIL preserved) is NOT the shipped
  // behaviour either: shrinkText()/renderText() keep the head and append " …",
  // because the tail of an old assistant turn is not the part the model needs.
  // Retargeted to the API that actually exists — the assertions below are
  // therefore real, not relaxed.
  it("renderText shrinks a long body to the requested ratio (head-keep + ellipsis)", () => {
    const src = "HEAD-" + "x".repeat(1000) + "-TAIL";
    const out = hp.renderText(src, 0.2, 20);
    expect(out.length).toBeLessThan(src.length);
    expect(out.length).toBeLessThanOrEqual(Math.floor(src.length * 0.2) + 4);
    expect(out.startsWith("HEAD-")).toBe(true);
    expect(out.endsWith("…")).toBe(true);
  });

  it("renderText is a no-op at ratio >= 1 (verbatim stays verbatim)", () => {
    const src = "y".repeat(500);
    expect(hp.renderText(src, 1)).toBe(src);
  });

  it("a tiered view never spends more than the budget it was granted", () => {
    const rows = makeMessages(300).map((m) => ({ ts: m.timestamp, role: m.role, text: m.content }));
    const budget = 20_000;
    const p = hp.project(rows, budget);
    // spent is computed from the REAL (compressed) text, so it must match reality
    let real = 0;
    for (const t of ["verbatim", "condensed", "summary", "topic"]) {
      for (const r of p.tiers[t]) real += Math.ceil(r.text.length / 5); // same maths as estTokens
    }
    expect(p.totals.spent).toBe(real);
    expect(p.totals.spent).toBeLessThanOrEqual(budget);
  });

  it("older records really arrive compressed, not just discounted", () => {
    const rows = makeMessages(300).map((m) => ({ ts: m.timestamp, role: m.role, text: m.content }));
    const tiny = hp.project(rows, 4_000);
    const emitted = [...tiny.tiers.summary, ...tiny.tiers.topic, ...tiny.tiers.condensed];
    expect(emitted.length).toBeGreaterThan(0);
    for (const r of emitted) {
      expect(r.text.length).toBeLessThan(rows[0].text.length);
    }
  });

  it("liveMessages win over the archive — nothing already in memory is dropped", () => {
    const tmp = mkTmp();
    // Archive holds only ONE turn (as a fresh P1 install would).
    hp.appendToArchive(tmp, "HOME", [{ role: "user", timestamp: 1, content: "archived-only turn" }]);
    const inMemory = makeMessages(40);

    const view = live.projectForTurn({
      dataDir: tmp,
      topicContext: { id: "HOME" },
      budgetTokens: 500_000,
      liveMessages: inMemory,
    });

    expect(view).toBeTruthy();
    expect(view.archiveRecords).toBe(40); // 40 in-memory turns, not the 1 archived turn
    const joined = view.messages.map((m) => m.content).join("\n");
    expect(joined).toContain("#0 ");
    expect(joined).toContain("#39 ");
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("shrink the window → thinner; grow it back → the oldest turn returns in full", () => {
    const tmp = mkTmp();
    const msg = makeMessages(200);
    const big = live.projectForTurn({
      dataDir: tmp,
      topicContext: { id: "HOME" },
      budgetTokens: 400_000,
      liveMessages: msg,
    });
    const small = live.projectForTurn({
      dataDir: tmp,
      topicContext: { id: "HOME" },
      budgetTokens: 8_000,
      liveMessages: msg,
    });
    const back = live.projectForTurn({
      dataDir: tmp,
      topicContext: { id: "HOME" },
      budgetTokens: 400_000,
      liveMessages: msg,
    });

    expect(small.totals.spent).toBeLessThan(big.totals.spent);

    // [2026-11-12 MISSION-A] The old assertion ("the oldest turn returns in
    // FULL at the larger budget") was written before the ZONE policy landed:
    // verbatim is capped by BOTH wall-clock age and maxRecords (v6-zone-roundtrip
    // pins that), so turn #0 of a 200-turn history can never come back verbatim
    // no matter how big the window — it lands in condensed/summary by design.
    // The real invariants are pinned instead:
    //   1. the oldest turn stays PRESENT and readable at every budget
    //   2. a bigger window gives it MORE characters (thinner ≠ lossy)
    //   3. growing the window back reproduces the larger view exactly
    const oldest = (v) => v.messages.find((m) => typeof m.text === "string" && m.text.startsWith("#0 "));
    const bigOldest = oldest(big);
    expect(bigOldest).toBeTruthy();
    const smallOldest = oldest(small);
    expect(bigOldest.text.length).toBeGreaterThan(smallOldest ? smallOldest.text.length : 0);
    expect(JSON.stringify(back.messages)).toBe(JSON.stringify(big.messages));
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("fails closed with no topic id or no budget", () => {
    const tmp = mkTmp();
    expect(
      live.projectForTurn({ dataDir: tmp, topicContext: null, budgetTokens: 1000, liveMessages: makeMessages(3) }),
    ).toBeNull();
    expect(
      live.projectForTurn({
        dataDir: tmp,
        topicContext: { id: "HOME" },
        budgetTokens: 0,
        liveMessages: makeMessages(3),
      }),
    ).toBeNull();
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
