"use strict";
/**
 * [BU-U1] Delivery-contract wording in Layer 3 (final delivery signal).
 *
 * Gap source: browser-use loop.py delivery-only final turn — its final phase
 * FORBIDS starting new actions and mandates reporting partial results.
 * YOY already HAS the mechanism (Layer 3 @ 88% + Layer 3b @ 95% tool strip)
 * but Layer 3's wording lacked three BU contract elements:
 *   1. explicit "do NOT start new actions" (YOY only said "no new subtasks")
 *   2. partial results are acceptable deliverables
 *   3. explicitly name what remains unfinished
 *
 * Pins the delivery-contract wording. Zero behaviour change: thresholds,
 * ordering, strip semantics all untouched.
 */
const path = require("path");
const { planStepThresholdNudge } = require(path.join(__dirname, "../../runtime/sdk/step-threshold-nudges.js"));

function nudgeAt(stepNumber) {
  const r = planStepThresholdNudge({ maxSteps: 40, stepNumber, steps: [] });
  return r && r.nudge ? r.nudge : "";
}

describe("BU-U1 layer-3 delivery contract", () => {
  test("Layer 3 fires at 88% of maxSteps", () => {
    const r = planStepThresholdNudge({ maxSteps: 40, stepNumber: 35, steps: [] });
    expect(r).not.toBeNull();
    expect(r.nudge).toBeDefined();
  });
  test("Layer 3 forbids starting new actions (not just subtasks)", () => {
    expect(nudgeAt(35)).toMatch(/DO NOT start new actions|No new actions/i);
  });
  test("Layer 3 mandates partial-result reporting", () => {
    expect(nudgeAt(35)).toMatch(/partial/i);
  });
  test("Layer 3 requires naming unfinished work explicitly", () => {
    expect(nudgeAt(35)).toMatch(/not (yet )?(finished|complete|done)|unfinished|still (pending|missing)/i);
  });
  test("Layers 1/2/3b thresholds and semantics unchanged", () => {
    expect(planStepThresholdNudge({ maxSteps: 40, stepNumber: 20, steps: [] })).toBeNull();
    expect(planStepThresholdNudge({ maxSteps: 40, stepNumber: 28, steps: [] }).nudge).toBeDefined();
    const strip = planStepThresholdNudge({ maxSteps: 40, stepNumber: 38, steps: [] });
    expect(strip.strip).toBe(true);
    expect(planStepThresholdNudge({ maxSteps: 40, stepNumber: 28, steps: [] }).nudge).not.toMatch(
      /DO NOT start new actions/i,
    );
  });
});
