/**
 * w1116 — autosave-quit band: single owner for the quit arm (清債 beat 2026-11-16)
 *
 * ROOT CAUSE
 * `src/main/autosave-quit-band.js` wraps its 60 s autosave interval in a
 * replace-not-stack lifecycle (W1110-A19), but that lifecycle covers ONLY the
 * interval. The `app.on("quit")` force-exit arm — which arms a 2 s
 * `process.exit(0)` — is created anonymously inside the byte-verbatim C530 zone
 * and is never tracked:
 *
 *   • Re-registration stacks it. EventEmitter keeps the first listener bound, so a
 *     second register leaves TWO quit listeners, each arming its own force-exit.
 *   • Teardown cannot release it. stopAutosaveQuitBand() returns true having cleared
 *     the interval while the quit listener — and its pending process.exit(0) — stays
 *     armed against torn-down state. In a vitest/harness process that is a real
 *     exit(0): the runner dies with no failing assertion to explain it.
 *
 * The fix must add lifecycle STRICTLY AROUND the zone: r129 G2 pins the zone
 * (including the quit arm) byte-verbatim inside the band, so the arm itself may
 * not be rewritten. Single owner is therefore established by capturing the
 * listener the zone arms and releasing it on the next register and on teardown.
 *
 * Pins (fail-first: A20-1/A20-2/A20-3 are RED before the fix)
 *   A20-1  double register ⇒ exactly ONE "quit" listener (single owner)
 *   A20-2  stopAutosaveQuitBand() ⇒ ZERO "quit" listeners
 *   A20-3  emit "quit" after teardown ⇒ process.exit NEVER called
 *   A20-4  behaviour preserved: one register ⇒ emit "quit" ⇒ one exit(0) after 2 s
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { EventEmitter } from "node:events";

const band = await import("../../main/autosave-quit-band.js");

function harness() {
  const app = new EventEmitter();
  const saveHistory = vi.fn();
  const relayState = { chatroomRelay: { saveHistory } };
  return { app, saveHistory, relayState };
}

describe("w1116 — autosave-quit band quit-arm single owner", () => {
  let exitSpy;

  beforeEach(() => {
    vi.useFakeTimers();
    exitSpy = vi.spyOn(process, "exit").mockImplementation(() => {});
  });

  afterEach(() => {
    try {
      band.stopAutosaveQuitBand?.();
    } catch (e) {
      // Bounded, non-silent: a teardown throw must not read as "clean".
      console.warn("[w1116-autosave-quit-arm] teardown failed:", e && e.message);
    }
    exitSpy.mockRestore();
    vi.useRealTimers();
  });

  it("A20-1: re-registration keeps exactly ONE quit listener", () => {
    const { app, relayState } = harness();
    band.registerAutosaveQuitBand({ app, relayState });
    expect(app.listenerCount("quit")).toBe(1);
    band.registerAutosaveQuitBand({ app, relayState });
    expect(app.listenerCount("quit")).toBe(1); // pre-fix: 2 (first listener unreachable)
    expect(app.listenerCount("quit")).toBe(1);
  });

  it("A20-2: teardown releases the quit listener", () => {
    const { app, relayState } = harness();
    band.registerAutosaveQuitBand({ app, relayState });
    expect(app.listenerCount("quit")).toBe(1);
    expect(band.stopAutosaveQuitBand()).toBe(true);
    expect(app.listenerCount("quit")).toBe(0); // pre-fix: 1 — teardown only cleared the interval
  });

  it("A20-3: a quit after teardown never force-exits the process", () => {
    const { app, relayState } = harness();
    band.registerAutosaveQuitBand({ app, relayState });
    band.stopAutosaveQuitBand();
    app.emit("quit");
    vi.advanceTimersByTime(2000);
    expect(exitSpy).not.toHaveBeenCalled(); // pre-fix: exit(0) fires and kills the runner
  });

  it("A20-4: behaviour preserved — one register, one quit ⇒ one exit(0) after 2 s", () => {
    const { app, relayState } = harness();
    band.registerAutosaveQuitBand({ app, relayState });
    app.emit("quit");
    vi.advanceTimersByTime(1999);
    expect(exitSpy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(exitSpy).toHaveBeenCalledTimes(1);
    expect(exitSpy).toHaveBeenCalledWith(0);
  });
});
