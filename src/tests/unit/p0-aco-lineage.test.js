const fs = require("fs");
const path = require("path");
// [AME C840 re-anchor] aco.js changed in PR #1580; source-contract pin re-verified.
// [re-anchor 2026-12-19] aco.js require path changed (script-weights moved ame/ -> sdk/); source-contract pin re-verified.
const { acoProcess, calculateBudget } = require("../../runtime/sdk/aco.js");
const { GraduatedSummarizer, TIERS } = require("../../runtime/sdk/graduated-summarizer.js");

describe("P0 ACO profile/action alignment", () => {
  // [2026-12-04 SUPERSEDES 85% pin] Boss: a 1M window is not optimally used at 85% —
  // practical optimum ~400K. New design: light 45% / balanced 55% / heavy 65% with
  // absolute ceilings 240K/400K/520K. A huge window can no longer hand the model an
  // unusable 826K of history. Same supersede as ctx-align-graduated-aco-budget.test.js.
  test("Heavy action threshold is 65% on a 1M window (ceiling-capped, supersedes 85%)", () => {
    const r = acoProcess({ contextUtilization: 0.8, contextProfile: "heavy", contextWindow: 1000000 });
    expect(r.effectiveUtilization).toBe(0.65);
    expect(r.didCompress).toBe(true);
    expect(r.action).toBe("compress");
    expect(calculateBudget(1000000, "heavy")).toBe(496500); // 520K ceiling − 23.5K overhead
  });

  test("Balanced and Light retain their selected profile targets", () => {
    expect(
      acoProcess({ contextUtilization: 0.76, contextProfile: "balanced", contextWindow: 1000000 }).didCompress,
    ).toBe(true);
    expect(acoProcess({ contextUtilization: 0.66, contextProfile: "light", contextWindow: 1000000 }).didCompress).toBe(
      true,
    );
  });
});

describe("P0 no summary-of-summary and lineage", () => {
  test("existing gs_summary is not folded into the next summary", () => {
    const gs = new GraduatedSummarizer();
    const old = {
      role: "assistant",
      type: "gs_summary",
      _gsSummary: true,
      content: "OLD SUMMARY MUST NOT BE COPIED",
      timestamp: 10,
    };
    const source = {
      role: "user",
      content: "ORIGINAL SOURCE",
      timestamp: 20,
      sourceId: "src-1",
      sourceHash: "hash-1",
      originalRef: "dci://s/1",
    };
    const r = gs.buildCompactedHistory([old, source], { keepRecent: 0, topicId: "t1" });
    expect(r.summaryMessage.content).not.toContain("OLD SUMMARY MUST NOT BE COPIED");
    expect(r.summaryMessage.content).toContain("ORIGINAL SOURCE");
    expect(r.summaryMessage._gsLineage.sourceIds).toContain("src-1");
    expect(r.summaryMessage._gsLineage.sourceHashes).toContain("hash-1");
    expect(r.summaryMessage._gsLineage.originalRefs).toContain("dci://s/1");
  });

  test("text-only guard strips data URI but preserves ordinary prose", () => {
    const gs = new GraduatedSummarizer();
    const r = gs.buildCompactedHistory(
      [
        { role: "user", content: "data:image/png;base64," + "A+/".repeat(100), timestamp: 1 },
        { role: "user", content: "plain text facts", timestamp: 2 },
      ],
      { keepRecent: 0 },
    );
    expect(r.summaryMessage.content).toContain("[binary attachment omitted]");
    expect(r.summaryMessage.content).toContain("plain text facts");
  });
});

describe("P0 source-contract presence", () => {
  test("production source exposes the new guards", () => {
    const aco = fs.readFileSync(path.join(__dirname, "../../runtime/sdk/aco.js"), "utf8");
    const gs = fs.readFileSync(path.join(__dirname, "../../runtime/sdk/graduated-summarizer.js"), "utf8");
    expect(aco).toContain("const effectiveUtil = profile.targetUtilization");
    expect(gs).toContain("_gsLineage");
    expect(gs).toContain('m?.type !== "gs_summary"');
  });
});
