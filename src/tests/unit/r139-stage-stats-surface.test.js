/**
 * r139-stage-stats-surface.test.js — [AME C139 / speed-p3] guards.
 * G1 stage-stats-lib exists + exports; G2 pure compute (hand-checked fixture);
 * G3 garbage filter (negative/>1h spans dropped); G4 relay-slash-stats split:
 * family zone byte-verbatim + delegation wired; G5 /tokenstats keeps its r45
 * contract AND surfaces the stage line; G6 engine-helpers ZERO contact this
 * cycle (r43 zones already pinned by r43 itself); G7 r39 headroom debt repaid
 * (slash-commands < 40,960 with real margin, not 17B).
 */
const fs = require("fs");
const path = require("path");
const SRC = path.join(__dirname, "..", "..", "..");
const libSrc = fs.readFileSync(path.join(SRC, "src/ai/stage-stats-lib.js"), "utf8");
const slashSrc = fs.readFileSync(path.join(SRC, "src/chatroom/relay-slash-commands.js"), "utf8");
const statsSrc = fs.readFileSync(path.join(SRC, "src/chatroom/relay-slash-stats.js"), "utf8");
const tableSrc = fs.readFileSync(path.join(SRC, "src/chatroom/relay-slash-command-table.js"), "utf8"); // debt 7.5 re-anchor 2026-11-17

describe("r139 stage-stats surface [AME C139]", () => {
  it("G1: stage-stats-lib.js exists with full export surface", () => {
    expect(libSrc).toContain("function computeStageStats(");
    expect(libSrc).toContain("function loadStageEntries(");
    expect(libSrc).toContain("function stageStatsLine(");
    expect(libSrc).toContain("module.exports = { STAGE_SPANS, computeStageStats, loadStageEntries, stageStatsLine };");
  });

  it("G2: computeStageStats is pure math — hand-checked fixture", () => {
    const { computeStageStats } = require(path.join(SRC, "src/ai/stage-stats-lib.js"));
    const mk = (rs, rd, gs, gd, as, ft) => ({
      stages: { recallStart: rs, recallDone: rd, gsStart: gs, gsDone: gd, agentStart: as, llmFirstToken: ft },
    });
    const st = computeStageStats([
      mk(0, 100, 100, 250, 0, 160),
      mk(0, 200, 200, 500, 0, 400),
      mk(0, 150, 150, 400, 0, 300),
    ]);
    expect(st.recall.p50).toBe(150); // sorted [100,150,200] lower-median
    expect(st.recall.p95).toBe(200); // nearest-rank ceil(3*0.95)-1 = idx 2
    expect(st.gs.p50).toBe(250); // gs spans [150,300,250] -> sorted [150,250,300] lower-median
    expect(st.totalToFirstToken.p95).toBe(400);
  });

  it("G3: clock garbage (negative or >1h spans) is dropped", () => {
    const { computeStageStats } = require(path.join(SRC, "src/ai/stage-stats-lib.js"));
    const st = computeStageStats([
      { stages: { recallStart: 0, recallDone: -50 } }, // negative -> dropped
      { stages: { recallStart: 0, recallDone: 72e5 } }, // 2h -> dropped
      { stages: { recallStart: 0, recallDone: 900 } }, // valid
    ]);
    expect(st.recall).toEqual({ n: 1, p50: 900, p95: 900 });
    expect(st.gs).toBeUndefined(); // no valid gs pairs at all
  });

  it("G4: /model+/usage family byte-verbatim in relay-slash-stats.js + delegation wired", () => {
    // dispatcher-delegate bridge wired in the caller (C33 pattern, .call-bound)
    expect(slashSrc).toContain('const { applySlashStatsMethods } = require("./relay-slash-stats.js");');
    expect(slashSrc).toContain("const statsRes = await applySlashStatsMethods.call(this, msgText, channelName);");
    expect(slashSrc).not.toContain("applySlashStatsMethods(proto");
    expect(statsSrc).toContain("async function applySlashStatsMethods(msgText, channelName)");
    // family handlers now live ONLY in the new module (gone from the old deck)
    expect(statsSrc).toContain('msgText === "/model"');
    expect(statsSrc).toContain('msgText === "/usage"');
    expect(statsSrc).not.toContain("applySlashStatsMethods(proto"); // repaired: dispatcher delegate, not proto-attach
    expect(slashSrc).not.toContain('msgText === "/model"');
    expect(slashSrc).not.toContain('msgText === "/usage"');
    // the cut zone keeps its signature internals (verbatim evidence)
    expect(statsSrc).toContain("this._formatKeyEntry(keys[currentIdx], currentIdx)");
    expect(statsSrc).toContain("this.tokenBudgetManager.getMonthlyReport()");
  });

  it("G5: /tokenstats keeps r45 contract + surfaces stage line (C139 surface)", () => {
    expect(tableSrc).toContain('name: "tokenstats", match: ["/tokenstats"], handler: "_slashTokenstats"'); // re-anchored 2026-11-17 debt 7.5: table row replaces the old if-line; body lifted verbatim
    expect(tableSrc).toContain('const { stageStatsLine } = require("../ai/stage-stats-lib.js");');
    expect(tableSrc).toContain("out += stageStatsLine();");
  });

  it("G6: engine-helpers.js untouched this cycle (r43 zones own its lineage)", () => {
    const helpersSrc = fs.readFileSync(path.join(SRC, "src/ai/engine-helpers.js"), "utf8");
    expect(helpersSrc).not.toContain("computeStageStats"); // C139 did NOT touch the pinned zones
    expect(helpersSrc).not.toContain("stageStatsLine");
  });

  it("G7: r39 headroom debt repaid — slash deck under the 40,960B red line with margin", () => {
    expect(slashSrc.length).toBeLessThan(40960);
    expect(slashSrc.length).toBeLessThan(39500); // real margin (~1.4KB+), not the old 17B knife-edge — re-anchor 2026-12-20 (help text /regenerate /tokenstats /restart, +2 lines; 27,798 B still under)
  });
});
