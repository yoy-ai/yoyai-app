/**
 * [CTX-V3 W1-2] defect B — zone sizing must be driven by the REAL token cost
 * of the pass, not a global "average message = 310 tokens" constant.
 *
 * Measured on heavy sessions the real mean is ~6,200 tok/msg (20x the
 * constant), so `estimatedMessages = budget / 310` over-stated how many
 * messages fit by ~20x: detail was kept as FULL far past the wire budget and
 * then trimmed in one cliff by ACO.
 *
 * Contract locked here:
 *   1. measureTokensPerMessage(messages) = real mean tokens of THIS pass
 *      (CJK-aware weighted units, +40 envelope per message, /CHARS_PER_TOKEN)
 *   2. calculateAdaptiveZones(window, tier, measured) uses the measured value
 *   3. no measurement (undefined) → unchanged calibrated fallback (310)
 *   4. measured value is clamped to a sane band before use
 */
const { describe, test, expect } = globalThis;
const {
  __calculateAdaptiveZones: zones,
  __measureTokensPerMessage: measure,
} = require("../../runtime/sdk/graduated-summarizer.js");
const { calculateBudget } = require("../../runtime/sdk/aco.js");

function mkMessages(n, repeat) {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({
      role: i % 2 ? "assistant" : "user",
      content: `[msg ${i}] ` + `fact-${i} decision-${i} `.repeat(repeat),
    });
  }
  return out;
}

describe("CTX-V3 W1-2 — token-accurate zone sizing (defect B)", () => {
  test("measureTokensPerMessage returns the REAL mean, not 310", () => {
    const small = measure(mkMessages(40, 20)); // ~140 tok/msg
    const big = measure(mkMessages(40, 900)); // ~6,000 tok/msg
    expect(small).toBeGreaterThan(50);
    expect(small).toBeLessThan(310);
    expect(big).toBeGreaterThan(3000); // the 310 constant would have said 310
  });

  test("empty / non-array input → null (caller falls back to the constant)", () => {
    expect(measure([])).toBeNull();
    expect(measure(null)).toBeNull();
    expect(measure(undefined)).toBeNull();
  });

  test("a heavy pass (6,200 tok/msg) gets much smaller zones than the constant implied", () => {
    const withConst = zones(1000000, "heavy");
    const withMeasured = zones(1000000, "heavy", 6200);
    expect(withMeasured.FULL_LIMIT).toBeLessThan(withConst.FULL_LIMIT);
    // rooms must stay monotonic and never below the hard floors
    expect(withMeasured.FULL_LIMIT).toBeGreaterThanOrEqual(10);
    expect(withMeasured.CONDENSED_LIMIT).toBeGreaterThanOrEqual(withMeasured.FULL_LIMIT);
    expect(withMeasured.SUMMARY_LIMIT).toBeGreaterThanOrEqual(withMeasured.CONDENSED_LIMIT);
  });

  test("no measurement → unchanged fallback derived from the calibrated constant", () => {
    const none = zones(1000000, "heavy");
    const explicit310 = zones(1000000, "heavy", 310);
    expect(none).toEqual(explicit310);
  });

  test("zone count is derived from the live ACO budget (single source of truth)", () => {
    const budget = calculateBudget(200000, "balanced");
    const z = zones(200000, "balanced", 310);
    expect(z.FULL_LIMIT).toBe(Math.max(10, Math.floor(Math.floor(budget / 310) * 0.25)));
  });

  test("bogus measurements are clamped, never trusted blindly", () => {
    const absurdLow = zones(1000000, "heavy", 1);
    const floor = zones(1000000, "heavy", 100);
    expect(absurdLow).toEqual(floor);
    const absurdHigh = zones(1000000, "heavy", 10 ** 9);
    const ceiling = zones(1000000, "heavy", 50000);
    expect(absurdHigh).toEqual(ceiling);
  });
});
