// c771-budget-attribution-wiring.test.js
// C771: TokenBudgetManager was fully built (per-thread attribution, USD estimate,
// threshold alerts) but BOTH production call sites dropped `meta` — so byThread
// stayed empty and 20.8M live tokens had zero cost attribution. Blade 2 also
// fixed getMonthlyReport, which priced models from a hardcoded table with a
// $5/M "default" that disagreed with the registry (glm-5.3 = 1.4/4.4) and
// silently fabricated spend for unpriced pseudo-models like "summarizer".
//
// Contract under test (observability ONLY — nothing here gates a call):
//   1. Both recordUsage call sites pass { threadId, inputTokens, outputTokens }.
//   2. Neither call site swallows a recording failure silently (W50 ratchet).
//   3. getMonthlyReport prices from the registry and SURFACES unpriced models
//      instead of inventing a default rate.
const { describe, test, expect } = globalThis;

const path = require("path");
const os = require("os");
const fs = require("fs");

const TokenBudgetManager = require("../../billing/token-budget-manager");

const REPO = path.join(__dirname, "../..");
const AI_METHODS = path.join(REPO, "chatroom/relay-ai-methods.js");
const PM_PIPELINE = path.join(REPO, "chatroom/relay-pm-pipeline.js");
// [2026-11-18] the cc96 split moved the engine-path recordUsage call into this step file
const AI_PIPELINE_BANDS = path.join(REPO, "chatroom", "relay-pm-steps", "ai-pipeline-bands.js");

function freshManager() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c771-"));
  return new TokenBudgetManager({ dataDir: dir, tier: "free" });
}

describe("C771 刀1 — recordUsage meta wiring at both live call sites", () => {
  test("legacy callAI path passes threadId + input/output split", () => {
    const src = fs.readFileSync(AI_METHODS, "utf8");
    // Behavioural pin (re-pinned after the complexity refactor moved the
    // call into a helper): the recordUsage meta must still carry a threadId
    // that falls back to "home" plus the input/output token split. The
    // receiver (this./relay.) is an implementation detail, not behaviour.
    expect(src).toMatch(/threadId:\s*\w+\._requestTopicId\s*\|\|\s*"home"/);
    expect(src).toMatch(/inputTokens:\s*usage\.input_tokens\s*\|\|\s*0/);
    expect(src).toMatch(/outputTokens:\s*usage\.output_tokens\s*\|\|\s*0/);
  });

  test("primary engine path passes threadId + engine requestType", () => {
    // [2026-11-18] Re-pinned after the cc96 split: the call lives in ai-pipeline-bands.js now, and the receiver is
    // `relay.` rather than `this.` - both are implementation details. What must NOT change is the attribution itself:
    // the model name, requestType "engine", the threadId fallback, and the input/output split.
    const src = fs.readFileSync(AI_PIPELINE_BANDS, "utf8");
    expect(src).toContain('engineResult.model || "unknown", "engine"');
    expect(src).toMatch(/threadId:\s*\w+\._requestTopicId\s*\|\|\s*"home"/);
    expect(src).toContain("outputTokens: _engOut");
    expect(src).toMatch(/inputTokens:\s*Math\.max\(0,/);
  });

  test("neither call site swallows a recording failure silently", () => {
    for (const f of [AI_METHODS, AI_PIPELINE_BANDS]) {
      const src = fs.readFileSync(f, "utf8");
      // The old shape was `.catch(() => {});` on recordUsage — a silent swallow.
      expect(/recordUsage\([^)]*\)\s*\.catch\(\(\)\s*=>\s*\{\s*\}\)/.test(src)).toBe(false);
      expect(src).toContain("[Budget]");
    }
  });
});

describe("C771 刀2 — getMonthlyReport cost accuracy", () => {
  test("registry-priced model is costed from registry rates, not the $5/M default", async () => {
    const mgr = freshManager();
    await mgr.load();
    await mgr.recordUsage(1_000_000, "glm-5.3", "direct");
    const r = await mgr.getMonthlyReport();
    expect(r.costSource).toBe("registry");
    // glm-5.3 registry pricing is 1.4 in / 4.4 out per 1M → midpoint 2.9.
    // The old hardcoded table had no glm entry and charged $5/M.
    expect(Number(r.estimatedCost)).toBeCloseTo(2.9, 1);
  });

  test("unpriced model is surfaced explicitly, never assigned a fabricated rate", async () => {
    const mgr = freshManager();
    await mgr.load();
    await mgr.recordUsage(2_000_000, "summarizer", "graduated_summarizer");
    const r = await mgr.getMonthlyReport();
    expect(r.unpricedModels).toContain("summarizer");
    // Zero fabricated dollars for a model we cannot price.
    expect(Number(r.estimatedCost)).toBe(0);
  });

  test("per-thread USD rollup is exposed on the report", async () => {
    const mgr = freshManager();
    await mgr.load();
    await mgr.recordUsage(1000, "glm-5.3", "direct", {
      threadId: "topic-x",
      inputTokens: 800,
      outputTokens: 200,
    });
    const r = await mgr.getMonthlyReport();
    expect(Object.keys(r.byThread)).toContain("topic-x");
    expect(r.estCostUsdByThread).toBeGreaterThan(0);
  });

  test("report shape stays backward compatible (existing keys preserved)", async () => {
    const mgr = freshManager();
    await mgr.load();
    const r = await mgr.getMonthlyReport();
    for (const k of [
      "totalTokens",
      "byModel",
      "byRequestType",
      "estimatedCost",
      "efficiency",
      "percentUsed",
      "daysRemaining",
    ]) {
      expect(r).toHaveProperty(k);
    }
  });
});
