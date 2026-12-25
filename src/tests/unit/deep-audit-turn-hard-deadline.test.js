// [launch-2 re-anchor 2026-12-20] agent-run-inner.js +10L (primeEmotionalTick() call before buildSystemPrompt — EMOTIONAL STATE section no longer lags one message) — pin re-verified green same-change per C771 刀3; no assertion flips.
// [w1219 re-anchor 2026-12-19] agent-run-inner.js +10L (setLastModelUsed() recorder right before the provider call) — pin re-verified green same-change per C771 刀3; no assertion flips.
/**
 * Turn-level hard deadline — the OUTERMOST stall net.
 *
 * Incident (2026-12-06, Grace): a z.ai ETIMEDOUT window left a turn wedged for 3+ hours with zero Step lines. Every
 * inner guard had a reason not to fire — the stream watchdog arms only after streamText() returns (the hang was in
 * fetch), the per-fetch AbortSignal is 10 min and the SDK re-issues the fetch, and the provider wrapper logs retries
 * but does not own the turn. The machine's reboot was what ended it.
 *
 * These tests pin the rule itself (fake timers) and the wiring (the deadline is armed at turn start, touched on every
 * finished step, and disarmed in a finally that covers success, error and cascade).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require_ = createRequire(import.meta.url);
const { createTurnDeadline, ABORT_REASON } = require_(path.join(ROOT, "src/runtime/sdk/turn-hard-deadline.js"));

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("turn hard deadline — the rule", () => {
  it("aborts the run when a turn produces no finished step within the budget", () => {
    const abort = vi.fn();
    const d = createTurnDeadline({ deadlineMs: 25 * 60 * 1000, abort });
    d.arm();
    vi.advanceTimersByTime(25 * 60 * 1000 + 1);
    expect(abort).toHaveBeenCalledTimes(1);
    expect(abort.mock.calls[0][0]).toBe(ABORT_REASON);
  });

  it("every finished step pushes the deadline out (legit long turns are never killed)", () => {
    const abort = vi.fn();
    const d = createTurnDeadline({ deadlineMs: 10 * 60 * 1000, abort });
    d.arm();
    for (let i = 0; i < 12; i++) {
      vi.advanceTimersByTime(9 * 60 * 1000); // 9 min of work
      d.touch(); // a step finished
    }
    vi.advanceTimersByTime(9 * 60 * 1000);
    expect(abort).not.toHaveBeenCalled(); // 108 min of real work, never idle for 10
  });

  it("a silent gap after real work still trips — work done earlier is not a licence to hang", () => {
    const abort = vi.fn();
    const d = createTurnDeadline({ deadlineMs: 10 * 60 * 1000, abort });
    d.arm();
    vi.advanceTimersByTime(5 * 60 * 1000);
    d.touch();
    vi.advanceTimersByTime(10 * 60 * 1000 + 1);
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it("fires at most once, and never throws into the turn if abort itself fails", () => {
    const abort = vi.fn(() => {
      throw new Error("abort exploded");
    });
    const d = createTurnDeadline({ deadlineMs: 1000, abort });
    d.arm();
    expect(() => vi.advanceTimersByTime(5000)).not.toThrow();
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it("NEVER fires while a tool is running (Boss: a tool run may legitimately take 30 min)", () => {
    const abort = vi.fn();
    let busy = true;
    const d = createTurnDeadline({ deadlineMs: 1000, abort, isBusy: () => busy });
    d.arm();
    for (let i = 0; i < 20; i++) vi.advanceTimersByTime(5000); // 100 s of "busy" at a 1 s deadline
    expect(abort).not.toHaveBeenCalled();
    expect(d.state().deferredByBusy).toBeGreaterThan(0);
    busy = false; // the tool finished and the turn then stalls
    vi.advanceTimersByTime(2000);
    expect(abort).toHaveBeenCalledTimes(1);
  });

  it("deadlineMs <= 0 disables the net entirely", () => {
    const abort = vi.fn();
    const d = createTurnDeadline({ deadlineMs: 0, abort });
    d.arm();
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(abort).not.toHaveBeenCalled();
  });

  it("a throwing abort is COUNTED, not swallowed (the ratchet red from the weekly scan)", () => {
    const abort = vi.fn(() => {
      throw new Error("abort exploded");
    });
    const d = createTurnDeadline({ deadlineMs: 1000, abort });
    d.arm();
    vi.advanceTimersByTime(2000);
    expect(abort).toHaveBeenCalledTimes(1);
    expect(d.state().abortFailures).toBe(1);
  });

  it("disarm cancels it — a finished turn must not abort the next one", () => {
    const abort = vi.fn();
    const d = createTurnDeadline({ deadlineMs: 1000, abort });
    d.arm();
    d.disarm();
    vi.advanceTimersByTime(5000);
    expect(abort).not.toHaveBeenCalled();
    expect(d.state().armed).toBe(false);
  });
});

describe("turn hard deadline — the wiring (host-thin, agent-run-inner is line-ratcheted)", () => {
  const SRC = readFileSync(path.join(ROOT, "src/runtime/sdk/agent-run-inner.js"), "utf8");
  const WIRE = readFileSync(path.join(ROOT, "src/runtime/sdk/turn-deadline-wire.js"), "utf8");
  // [#960-d re-anchor 2026-12-09] agent-run-inner.js +4L — the stream-loop ctx now
  // carries actionLedger + toolResultDigest (inputs of the with-work runtime-abort
  // hand-over in ./run-inner-catch-cascade.js). Content-only anchors below are
  // untouched by that addition: re-verified green in the same change per C771 刀3; no flips.

  it("is armed at turn start — after the run's abort controller is wired to the stream", () => {
    const signal = SRC.indexOf("streamArgs.abortSignal = _taskAbort.signal;");
    const arm = SRC.indexOf('require("./turn-deadline-wire").armTurnDeadline(');
    expect(signal).toBeGreaterThan(-1);
    expect(arm).toBeGreaterThan(signal);
  });

  it("is touched on every finished step", () => {
    const step = SRC.indexOf('require("./turn-heartbeat").touch(this.dataDir);');
    const touch = SRC.indexOf("touchTurnDeadline(_tdHolder)");
    expect(step).toBeGreaterThan(-1);
    expect(touch).toBeGreaterThan(step);
  });

  it("a finished step disarms it — the stream watchdog owns stall detection from there", () => {
    const body = WIRE.slice(WIRE.indexOf("function touchTurnDeadline"), WIRE.indexOf("function disarmTurnDeadline"));
    expect(body).toContain("holder._turnDeadline.disarm()");
  });

  it("is disarmed in a finally — success, error and cascade are all covered", () => {
    expect(SRC).toMatch(/\} finally \{\s*\n\s*require\("\.\/turn-deadline-wire"\)\.disarmTurnDeadline\(_tdHolder\);/);
  });

  it("aborts the run's own controller — the signal the cascade already understands", () => {
    expect(WIRE).toMatch(/taskAbort\.abort\(reason\)/);
    expect(WIRE).toMatch(/taskAbort\.signal\.aborted/); // never abort an already-aborted run
  });

  it("the host pays only a handful of lines (r185/r196 keep the host under its ratchet)", () => {
    const added = (SRC.match(/turn-deadline-wire|_tdHolder/g) || []).length;
    expect(added).toBeLessThanOrEqual(8);
  });
});
