/**
 * w1110 — nerve module-level timers: replace-not-stack + real teardown (AME W1110-A18)
 *
 * Two Wave-3/Wave-5 resilience families arm MODULE-LEVEL intervals and never
 * release them:
 *   • nerve-watchdog-family.js   → `_watchdogInterval`  (30 s)
 *   • nerve-degradation-family.js → `_chaosTimer`       (4 h)
 *
 * Both are `let x = null` at module scope with zero `clearInterval(x)` anywhere
 * in the repo (verified by grep), and neither `wire*` function checks for an
 * existing handle before arming. Consequence: every re-wire overwrites the
 * handle and the previous interval becomes permanently unreachable — it keeps
 * firing against a dead relay forever, and nothing can ever stop it.
 *
 * Pins:
 *   A18-1  watchdog: double wire ⇒ exactly ONE live interval (replace-not-stack)
 *   A18-2  watchdog: stopSelfHealingWatchdog() ⇒ ZERO live intervals + state reset
 *   A18-3  watchdog: re-wire after stop re-arms exactly one (no dead follow-up)
 *   A18-4  chaos:    double wire ⇒ exactly ONE live interval
 *   A18-5  chaos:    stopChaosAndPredictive() ⇒ ZERO live intervals
 *   A18-6  source:   both modules expose the teardown symbol (contract)
 *
 * Fail-first: every A18-1..A18-5 assertion is RED on pre-fix source because the
 * second wire stacks a second handle and no stop* export exists.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const watchdogFamily = await import("../../chatroom/nerve-watchdog-family.js");
const degradationFamily = await import("../../chatroom/nerve-degradation-family.js");

// One owner for teardown. A stop() that throws is real information — it must not
// vanish, and it must not flood the reporter when the suite re-runs hot, so the
// first failure per label is reported and later ones are absorbed by the Set.
const teardownReported = new Set();

function stopQuietly(label, stop) {
  try {
    stop();
  } catch (err) {
    if (!teardownReported.has(label)) {
      teardownReported.add(label);
      console.warn(`[w1110] teardown ${label} failed:`, err && err.message);
    }
  }
}

function stubRelay() {
  return { yar: {}, smartRouter: null, _contextStats: null };
}

describe("w1110 — nerve module timer teardown", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    // Never leak handles between cases — this is the whole point of the fix.
    stopQuietly("watchdog", () => watchdogFamily.stopSelfHealingWatchdog?.());
    stopQuietly("chaos", () => degradationFamily.stopChaosAndPredictive?.());
    vi.useRealTimers();
  });

  it("A18-1: watchdog double wire replaces instead of stacking", () => {
    const before = vi.getTimerCount();
    watchdogFamily.wireSelfHealingWatchdog(stubRelay());
    watchdogFamily.wireSelfHealingWatchdog(stubRelay());
    const after = vi.getTimerCount();
    expect(after - before).toBe(1); // pre-fix: 2 (orphaned handle unreachable)
  });

  it("A18-2: stopSelfHealingWatchdog clears the interval and resets state", () => {
    expect(typeof watchdogFamily.stopSelfHealingWatchdog).toBe("function");
    const before = vi.getTimerCount();
    watchdogFamily.wireSelfHealingWatchdog(stubRelay());
    expect(vi.getTimerCount()).toBe(before + 1);

    const stopped = watchdogFamily.stopSelfHealingWatchdog();
    expect(stopped).toBe(true); // reports a real release, not a no-op
    expect(vi.getTimerCount()).toBe(before);
    // Idempotent: a second stop is a clean no-op, not a throw.
    expect(watchdogFamily.stopSelfHealingWatchdog()).toBe(false);
    expect(vi.getTimerCount()).toBe(before);
  });

  it("A18-3: watchdog re-arms cleanly after teardown", () => {
    const before = vi.getTimerCount();
    watchdogFamily.wireSelfHealingWatchdog(stubRelay());
    watchdogFamily.stopSelfHealingWatchdog();
    watchdogFamily.wireSelfHealingWatchdog(stubRelay());
    expect(vi.getTimerCount()).toBe(before + 1);
    watchdogFamily.stopSelfHealingWatchdog();
    expect(vi.getTimerCount()).toBe(before);
  });

  it("A18-4: chaos wire replaces instead of stacking", () => {
    const before = vi.getTimerCount();
    degradationFamily.wireChaosAndPredictive(stubRelay());
    degradationFamily.wireChaosAndPredictive(stubRelay());
    const after = vi.getTimerCount();
    expect(after - before).toBe(1); // pre-fix: 2
  });

  it("A18-5: stopChaosAndPredictive clears the 4h interval", () => {
    expect(typeof degradationFamily.stopChaosAndPredictive).toBe("function");
    const before = vi.getTimerCount();
    degradationFamily.wireChaosAndPredictive(stubRelay());
    expect(vi.getTimerCount()).toBe(before + 1);

    expect(degradationFamily.stopChaosAndPredictive()).toBe(true);
    expect(vi.getTimerCount()).toBe(before);
    expect(degradationFamily.stopChaosAndPredictive()).toBe(false);
  });

  it("A18-6: both teardown symbols are exported on module.exports", () => {
    expect(Object.keys(watchdogFamily)).toContain("stopSelfHealingWatchdog");
    expect(Object.keys(degradationFamily)).toContain("stopChaosAndPredictive");
  });
});
