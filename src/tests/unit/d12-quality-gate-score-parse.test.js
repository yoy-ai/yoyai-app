/**
 * D12-F001 — quality-gate must not inflate a legitimate score of 0.0 to 1.0.
 *
 * FAIL-FIRST PROOF (regression for the defect fixed 2026-10-12):
 * parseLlmEvaluation did `score = parseFloat(value) || 1.0`. parseFloat("0.0") === 0,
 * which is FALSY, so the worst possible judge score (0.0) was silently rewritten to
 * the BEST score (1.0). The refine loop then recorded/stored an inflated score and the
 * convergence tracker saw a near-perfect score — a "假通過" (false-pass) surface.
 *
 * The fix keeps the parsed number whenever it is not NaN.
 *
 * Uses Vitest globals (describe/it/expect).
 */
const { parseLlmEvaluation } = require("../../runtime/loop-engine/quality-gate.js");

describe("D12-F001 — quality-gate LLM score parsing", () => {
  it("keeps a legitimate SCORE|0.0 (worst) instead of inflating it to 1.0", () => {
    const r = parseLlmEvaluation("SCORE|0.0\nPASSED|false\nISSUE|accuracy|high|wrong answer");
    expect(r.score).toBe(0);
    expect(r.passed).toBe(false);
    expect(r.issues.length).toBe(1);
  });

  it("parses an ordinary fractional score", () => {
    const r = parseLlmEvaluation("SCORE|0.85\nPASSED|true");
    expect(r.score).toBeCloseTo(0.85);
    expect(r.passed).toBe(true);
  });

  it("falls back to 1.0 only when the score is genuinely absent/unparseable", () => {
    const r = parseLlmEvaluation("PASSED|true");
    expect(r.score).toBe(1.0);
  });
});
