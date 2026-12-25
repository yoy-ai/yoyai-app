// [guard-drift re-anchor 2026-12-21] src/runtime/sdk/aco.js touched by CTX-V3 W3-1 (two-tier safety net: S1 90% Zone-3 trim then S2) — this guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-21] src/runtime/sdk/aco.js touched by CTX-V3 W2-2 (Zone-1 floor + continuous Zone-3-only trim) — this guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [re-anchor 2026-12-21] CTX-V3 W2-1: graduated-summarizer.js touched (zone ledger build + assert per compression pass) — pin re-verified, assertions unchanged.
const fs = require("fs");
const path = require("path");
// [AME C840 re-anchor] aco.js changed in PR #1580; source-contract pin re-verified.
// [re-anchor 2026-12-19] aco.js require path changed (script-weights moved ame/ -> sdk/); source-contract pin re-verified.
const { acoProcess, calculateBudget } = require("../../runtime/sdk/aco.js");
const { GraduatedSummarizer, TIERS } = require("../../runtime/sdk/graduated-summarizer.js");

describe("P0 ACO profile/action alignment", () => {
  // [2026-12-21 CTX-V3 SUPERSEDES the 45/55/65 pin] Boss: the per-profile absolute
  // ceilings (240K/400K/520K) silently capped a 1M window to 21.6/37.6/49.6% and
  // the compression trigger could never fire (budget << trigger). New scheme:
  // light 50% / balanced 65% / heavy 80% of the window; ONE 800K ceiling for 2M+.
  // Same supersede as ctx-align-graduated-aco-budget.test.js.
  test("Heavy action threshold is 80% on a 1M window (CTX-V3, supersedes 65%)", () => {
    const r = acoProcess({ contextUtilization: 0.85, contextProfile: "heavy", contextWindow: 1000000 });
    expect(r.effectiveUtilization).toBe(0.8);
    expect(r.didCompress).toBe(true);
    expect(r.action).toBe("compress");
    // [re-anchor 2026-12-21] CTX-V3 W1-3: % of the USABLE window (776500 → 781200).
    expect(calculateBudget(1000000, "heavy")).toBe(781200); // 976.5K usable × 0.80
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
