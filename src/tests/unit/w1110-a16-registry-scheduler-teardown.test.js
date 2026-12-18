/**
 * W1110-A16 pin — registry auto-updater scheduler must have a real teardown.
 *
 * Baseline defect (pre-fix, main @ ec5de5b92):
 *   `startWeeklyRegistryUpdate()` armed TWO handles:
 *     1. `const _firstRunTimer = setTimeout(...)` — function-local const, never
 *        stored, never returned, therefore unreachable/un-cancellable.
 *     2. `_weeklyTimer = setInterval(...)` — returned, but the module had ZERO
 *        `clearInterval` calls. No stop API existed at all.
 *   Consequence: a pending jittered first run (30s → ~59.5min) could still fire
 *   `main()` — and write `ai-model-registry-update-report.json` — after the app
 *   or a test had torn the scheduler down.
 *
 * These pins assert handle lifecycle directly (timer counts), not call order.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import updater from "../../ai/registry-auto-updater.js";

const start = () => updater.startWeeklyRegistryUpdate(60 * 1000);

describe("W1110-A16 registry scheduler teardown", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // Optional-chained on purpose: pre-fix this API does not exist, and each
    // assertion below must fail on its own merit rather than erroring here.
    updater.stopWeeklyRegistryUpdate?.();
  });

  afterEach(() => {
    updater.stopWeeklyRegistryUpdate?.();
    vi.useRealTimers();
  });

  it("A16-1 exposes an idempotent teardown", () => {
    expect(typeof updater.stopWeeklyRegistryUpdate).toBe("function");
  });

  it("A16-2 start arms both handles; stop releases ALL of them", () => {
    const handle = start();
    expect(handle).toBeTruthy();
    // 1 jittered first-run timeout + 1 weekly interval
    expect(vi.getTimerCount()).toBe(2);

    const stopped = updater.stopWeeklyRegistryUpdate();
    expect(stopped).toBe(true);
    // The regression: pre-fix the first-run timeout survived forever.
    expect(vi.getTimerCount()).toBe(0);
  });

  it("A16-3 stop cancels the PENDING first run (no post-teardown work)", () => {
    const handle = start();
    expect(handle).toBeTruthy();
    updater.stopWeeklyRegistryUpdate();

    // Max first-run delay is 30s + 0..59min (~59.5min). Jump well past it.
    vi.advanceTimersByTime(2 * 60 * 60 * 1000);

    expect(vi.getTimerCount()).toBe(0);
  });

  it("A16-4 stop is idempotent and restart re-arms cleanly", () => {
    start();
    expect(updater.stopWeeklyRegistryUpdate()).toBe(true);
    expect(updater.stopWeeklyRegistryUpdate()).toBe(false); // nothing left

    const restarted = start();
    expect(restarted).toBeTruthy();
    expect(vi.getTimerCount()).toBe(2);
    expect(updater.stopWeeklyRegistryUpdate()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
