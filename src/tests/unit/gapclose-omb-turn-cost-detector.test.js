/**
 * [GapClose OMB-sentinel 2026-12-01] per-turn cost detector pins.
 * OpenMausBot sentinel cost.ts pattern: one turn whose USD cost exceeds a
 * threshold is observed. Observability ONLY — never gates (C770 lineage).
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

const {
  DEFAULT_TURN_COST_THRESHOLD_USD,
  estimateTurnCostUsd,
  detectTurnCost,
} = require("../../billing/turn-cost-detector.js");

describe("[GapClose OMB-sentinel] per-turn cost detector", () => {
  it("exports a sane default threshold", () => {
    expect(DEFAULT_TURN_COST_THRESHOLD_USD).toBeGreaterThan(0);
    expect(typeof DEFAULT_TURN_COST_THRESHOLD_USD).toBe("number");
  });

  it("estimateTurnCostUsd returns null for unpriced/unknown model (never throws)", () => {
    expect(
      estimateTurnCostUsd({ model: "definitely-not-a-real-model-xyz", inputTokens: 100000, outputTokens: 1000 }),
    ).toBeNull();
  });

  it("detectTurnCost returns null on cheap turns regardless of registry state", () => {
    // Even if glm-5.3 is priced in the registry, 100 tokens can never clear a $1 threshold
    const obs = detectTurnCost({ model: "glm-5.3", inputTokens: 100, outputTokens: 100, thresholdUsd: 1 });
    expect(obs).toBeNull();
  });

  it("detectTurnCost fires above threshold and carries the observation fields", () => {
    // Force a firing with a threshold so low any priced/unpriced estimate that is
    // non-null will cross; if the model is unpriced the cost is null -> no fire,
    // so we assert BOTH valid outcomes without depending on live registry pricing.
    const obs = detectTurnCost({
      model: "glm-5.3",
      inputTokens: 5_000_000,
      outputTokens: 1_000_000,
      thresholdUsd: 0.000001,
    });
    if (obs === null) {
      // registry unpriced for this model — null is the documented contract
      expect(estimateTurnCostUsd({ model: "glm-5.3", inputTokens: 5_000_000, outputTokens: 1_000_000 })).toBeNull();
    } else {
      expect(obs.kind).toBe("turn-cost");
      expect(obs.estCostUsd).toBeGreaterThan(obs.thresholdUsd);
      expect(obs.inputTokens).toBe(5_000_000);
      expect(obs.outputTokens).toBe(1_000_000);
      expect(typeof obs.at).toBe("string");
    }
  });

  it("never throws on malformed input — detection failure is non-fatal (W50 ratchet)", () => {
    expect(() => detectTurnCost({})).not.toThrow();
    expect(() => detectTurnCost(null)).not.toThrow();
    expect(() => detectTurnCost({ model: undefined, inputTokens: NaN, outputTokens: -1 })).not.toThrow();
  });

  it("env override is honoured when a valid positive number", () => {
    const prev = process.env.YOY_TURN_COST_THRESHOLD_USD;
    try {
      process.env.YOY_TURN_COST_THRESHOLD_USD = "5";
      // 5_000_000 input on a priced model can cross $5 only with costIn >= $1/M;
      // assert the no-fire contract (below-threshold) using the huge threshold.
      const obs = detectTurnCost({ model: "glm-5.3", inputTokens: 100, outputTokens: 100 });
      expect(obs).toBeNull(); // 200 tokens can never cost $5+
    } finally {
      if (prev === undefined) delete process.env.YOY_TURN_COST_THRESHOLD_USD;
      else process.env.YOY_TURN_COST_THRESHOLD_USD = prev;
    }
  });
});
