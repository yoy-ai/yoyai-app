/**
 * CTX-V3 W1-3 — budget v3 (defect C + A), 2026-12-21.
 *
 * C: the profile % now applies to the USABLE window (window − 23.5K overhead).
 *    1M heavy = 781,200 (was 776,500); 200K balanced = 114,725 (was 106,500).
 * A: didCompress compares ACTUAL budget usage — (budget + overhead) / window —
 *    instead of contextUtilization against the raw profile %.
 */
const { acoProcess, calculateBudget, calculateCompressionTrigger } = require("../../runtime/sdk/aco.js");

const OVERHEAD = 12000 + 3500 + 8000; // systemPrompt + toolSchemas + outputReserve

describe("CTX-V3 W1-3 budget v3 — % of the usable window", () => {
  it("1M heavy = 781,200 and 200K balanced = 114,725", () => {
    expect(calculateBudget(1000000, "heavy")).toBe(781200);
    expect(calculateBudget(200000, "balanced")).toBe(114725);
    expect(calculateBudget(1000000, "heavy")).toBe(Math.floor((1000000 - OVERHEAD) * 0.8));
  });

  it("the overhead is charged once, before the %", () => {
    expect(calculateBudget(128000, "light")).toBe(52250); // 104.5K × 0.50
    expect(calculateBudget(1000000, "heavy")).toBeGreaterThan(776500); // old formula
  });

  it("the single 800K ceiling still guards 2M+ windows", () => {
    expect(calculateBudget(2000000, "heavy")).toBe(800000);
  });
});

describe("CTX-V3 W1-3 defect A — trigger compares budget usage, not window %", () => {
  it("trigger = (budget + overhead) / window", () => {
    expect(calculateCompressionTrigger(1000000, "heavy")).toBeCloseTo((781200 + OVERHEAD) / 1000000, 9);
    expect(calculateCompressionTrigger(200000, "balanced")).toBeCloseTo((114725 + OVERHEAD) / 200000, 9);
  });

  it("1M heavy: 80% total usage is still inside budget (no-op), 81% compresses", () => {
    const under = acoProcess({ contextUtilization: 0.8, contextProfile: "heavy", contextWindow: 1000000 });
    expect(under.didCompress).toBe(false);
    expect(under.action).toBe("no-op");
    const over = acoProcess({ contextUtilization: 0.81, contextProfile: "heavy", contextWindow: 1000000 });
    expect(over.didCompress).toBe(true);
    expect(over.action).toBe("compress");
  });

  it("200K balanced: 69% is inside budget, 70% compresses", () => {
    expect(
      acoProcess({ contextUtilization: 0.69, contextProfile: "balanced", contextWindow: 200000 }).didCompress,
    ).toBe(false);
    expect(acoProcess({ contextUtilization: 0.7, contextProfile: "balanced", contextWindow: 200000 }).didCompress).toBe(
      true,
    );
  });

  it("exposes triggerUtilization so callers and logs agree with the decision", () => {
    const r = acoProcess({ contextUtilization: 0.5, contextProfile: "balanced", contextWindow: 200000 });
    expect(r.triggerUtilization).toBeCloseTo(calculateCompressionTrigger(200000, "balanced"), 9);
    expect(r.effectiveUtilization).toBe(0.65);
  });
});
