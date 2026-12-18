/**
 * D10-F001 — ConvergenceTracker oscillation detection must actually fire.
 *
 * FAIL-FIRST PROOF (regression for the defect fixed 2026-10-12):
 * The oscillation branch used `oscillations >= this.window - 1`. With window=3 the
 * i=1 iteration always yields prevDiff=0 (no previous sample), so the MAX attainable
 * oscillation count inside a window is window-2 (1 when window=3). The condition was
 * therefore unsatisfiable for every window — a dead safety branch. A refinement that
 * oscillated without improving was never stopped by the oscillation guard.
 *
 * The fix requires >= max(1, window-2) reversals.
 *
 * Uses Vitest globals (describe/it/expect).
 */
const { ConvergenceTracker } = require("../../runtime/loop-engine/safety-guard.js");

describe("D10-F001 — convergence oscillation detection", () => {
  it("stops on a non-monotonic reversal (down after an up) without a new best", () => {
    const c = new ConvergenceTracker(); // default window = 3
    c.record(0.5);
    c.record(0.7); // improvement → best
    const r = c.record(0.55); // reverses direction, no new best
    expect(r.shouldStop).toBe(true);
    expect(r.reason).toBe("oscillation");
  });

  it("does NOT stop a monotonic improvement (no false positive)", () => {
    const c = new ConvergenceTracker();
    c.record(0.4);
    c.record(0.6);
    const r = c.record(0.75);
    expect(r.shouldStop).toBe(false);
  });

  it("still reports the near-perfect threshold stop", () => {
    const c = new ConvergenceTracker();
    c.record(0.92);
    // threshold branch: >= 0.9
    expect(c.record(0.92).shouldStop).toBe(true);
  });
});
