/**
 * w1110 — autosave-quit band: replace-not-stack + real teardown (AME W1110-A19)
 *
 * `src/main/autosave-quit-band.js` (AME C530 extraction) arms a 60 s chat-history
 * autosave interval with `.unref()` — but the repo has ZERO `clearInterval` for it,
 * no teardown export, and no existing-handle guard before arming:
 *
 *   • Re-invocation stacks.  The factory is the C224/C424/C426 DI idiom (called from
 *     src/main.js:839) and is trivially re-invocable by a hot-restart, a re-require in
 *     a harness, or a future second boot path.  Two invocations ⇒ two 60 s writers
 *     ticking the same history file, and the first handle becomes unreachable forever.
 *   • No release path.  Nothing in the module can stop the interval, so any test/harness
 *     that pokes the factory leaves a live timer touching a torn-down relay.
 *
 * Why BOTH existing censuses miss this (same structural blind spot as W1110-A18):
 *   - scripts/audit-interval-leaks.js      → only reports DISCARDED handles (no binding)
 *   - scripts/audit-timer-async-callback.cjs → only reports unguarded async callbacks
 *   A bound + unref'd handle with zero lifecycle is invisible to both.
 *
 * Pins:
 *   A19-1  double register ⇒ exactly ONE live interval (replace-not-stack)
 *   A19-2  stopAutosaveQuitBand() ⇒ ZERO live intervals, returns true then false (idempotent)
 *   A19-3  after stop, 180 s of ticks ⇒ no further saveHistory() calls
 *   A19-4  behaviour preserved: single register ticks once per 60 s (2 calls at 120 s)
 *   A19-5  stop with nothing armed ⇒ false, no throw (unconditional-call safe)
 *   A19-6  source contract: teardown export + a clearInterval + unref retained
 *
 * Fail-first: A19-1 is RED pre-fix (delta 2, not 1) and A19-2/3/5 are RED (no export).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";

const band = await import("../../main/autosave-quit-band.js");

const ROOT = path.resolve(__dirname, "../../..");
const BAND_P = path.join(ROOT, "src/main/autosave-quit-band.js");

// Bounded trail for the teardown catch: at most ONE warn per process lifetime, so a
// genuine teardown failure is visible without a per-case console flood. Not a guard —
// no retry, no behaviour change, the test outcome is unchanged.
let _teardownWarned = false;

function harness() {
  const app = new EventEmitter();
  const saveHistory = vi.fn();
  const relayState = { chatroomRelay: { saveHistory } };
  return { app, relayState, saveHistory };
}

describe("w1110 — autosave-quit band timer lifecycle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    // Never leak handles between cases — that is the whole point of the fix.
    try {
      band.stopAutosaveQuitBand?.();
    } catch (e) {
      // A swallowed teardown failure is exactly how a live timer reads as "clean";
      // keep it visible, bounded to one line per process (no retry, no guard).
      if (!_teardownWarned) {
        _teardownWarned = true;
        console.warn("[w1110-autosave-quit-band] teardown failed:", e && e.message);
      }
    }
    vi.useRealTimers();
  });

  it("A19-1: double register replaces instead of stacking", () => {
    const { app, relayState } = harness();
    const before = vi.getTimerCount();
    band.registerAutosaveQuitBand({ app, relayState });
    band.registerAutosaveQuitBand({ app, relayState });
    expect(vi.getTimerCount() - before).toBe(1); // pre-fix: 2 (orphaned handle unreachable)
  });

  it("A19-2: stopAutosaveQuitBand clears the interval and is idempotent", () => {
    expect(typeof band.stopAutosaveQuitBand).toBe("function");
    const { app, relayState } = harness();
    const before = vi.getTimerCount();
    band.registerAutosaveQuitBand({ app, relayState });
    expect(vi.getTimerCount()).toBe(before + 1);

    expect(band.stopAutosaveQuitBand()).toBe(true); // reports a real release
    expect(vi.getTimerCount()).toBe(before);
    expect(band.stopAutosaveQuitBand()).toBe(false); // clean no-op, not a throw
    expect(vi.getTimerCount()).toBe(before);
  });

  it("A19-3: no saveHistory() after teardown", () => {
    const { app, relayState, saveHistory } = harness();
    band.registerAutosaveQuitBand({ app, relayState });
    vi.advanceTimersByTime(60_000);
    expect(saveHistory).toHaveBeenCalledTimes(1);
    band.stopAutosaveQuitBand();
    vi.advanceTimersByTime(180_000); // three would-be ticks
    expect(saveHistory).toHaveBeenCalledTimes(1); // frozen at the pre-stop count
  });

  it("A19-4: behaviour preserved — one write per 60 s on a single registration", () => {
    const { app, relayState, saveHistory } = harness();
    band.registerAutosaveQuitBand({ app, relayState });
    vi.advanceTimersByTime(59_999);
    expect(saveHistory).toHaveBeenCalledTimes(0);
    vi.advanceTimersByTime(1);
    expect(saveHistory).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(saveHistory).toHaveBeenCalledTimes(2);
  });

  it("A19-5: stop before any registration is a clean false", () => {
    expect(band.stopAutosaveQuitBand()).toBe(false);
  });

  it("A19-6: source contract — teardown symbol, clearInterval, unref retained", () => {
    const src = fs.readFileSync(BAND_P, "utf8");
    expect(src).toContain("module.exports.stopAutosaveQuitBand = function stopAutosaveQuitBand(");
    expect((src.match(/clearInterval\s*\(/g) || []).length).toBeGreaterThanOrEqual(1);
    expect(src).toContain(".unref()");
    expect(src.includes("require(")).toBe(false); // still zero top-level requires
  });
});
