import { describe, it, expect, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const { DeepTaskCounter } = require("../../account/deep-task-counter.js");
const { EntitlementGate } = require("../../account/entitlement-gate.js");
const {
  DeepTaskCapWatch,
  DEFAULT_CAP_WATCH_INTERVAL_MS,
  MIN_INTERVAL_MS,
} = require("../../account/deep-task-cap-watch.js");

/**
 * W150 — THE 20-MINUTE CAP FINALLY HAS A CLOCK (Launch Bible §4 + §5).
 *
 * §4: "single task max 20 min / 150 actions (then ask user to spend another)".
 * §5: at any limit the product must NEVER go silent.
 *
 * The cap RULE was correct, and so was the whole chain that tells the user
 * about it (counter.getCapNotice -> gate.getMeter().capNotice -> preload ->
 * renderer banner + refund button). What was missing was anyone to run it:
 *
 *   - `getCapNotice()` reports only units that are ALREADY closed;
 *   - the only code that closed them was `_activeUnitFor()`, reachable solely
 *     through `beginOrContinue()` / `recordAction()`;
 *   - `recordAction()` has no caller anywhere in the app;
 *   - the renderer meter does not poll.
 *
 * So a task that blew 20 minutes kept running, no unit was ever closed, no
 * banner could render, and the user was only informed whenever they happened
 * to start their NEXT instruction. A cap with no clock is not a cap.
 *
 * `enforceCaps()` is that clock, and `_capStateOf()` is the single definition
 * the lazy path and the sweeper now share so they can never drift.
 */

const MIN = 60 * 1000;
const BASE = new Date(2026, 9, 21, 12, 0, 0).getTime(); // 21 Oct 2026, 12:00 local

function newCounter(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w150-"));
  return new DeepTaskCounter(
    Object.assign(
      {
        storePath: path.join(dir, "ledger.json"),
        dailyLimit: 5,
        maxTaskDurationMs: 20 * MIN,
        maxActionsPerTask: 150,
      },
      overrides,
    ),
  );
}

/** A gate-shaped object with a real counter, without booting the whole gate. */
function gateWith(counter) {
  const gate = Object.create(EntitlementGate.prototype);
  gate.counter = counter;
  gate.mode = "enforce";
  return gate;
}

/**
 * One genuinely RUNNING task: actions every 4 minutes keep each idle gap under
 * `pauseResetMs` (5 min), so `activeSince` stays pinned to BASE and the
 * 20-minute overrun is continuous work rather than a sequence of short bursts.
 *
 * Note: a SINGLE action at t+19min would reset the continuous clock to t+19min
 * (a pause longer than 5 min is a pause, not work) and the task would then be
 * only one minute old — which is exactly the rule we do not want to weaken.
 */
function runningTaskAt19Min(counter, key = "conv1:turn1", opts = {}) {
  counter.beginOrContinue(key, Object.assign({ now: BASE }, opts));
  for (let m = 4; m <= 16; m += 4) counter.recordAction(key, { now: BASE + m * MIN });
  return key;
}

describe("W150 enforceCaps stops an overrunning task on time", () => {
  it("closes a unit that has passed the 20-minute cap", () => {
    const counter = newCounter();
    const key = runningTaskAt19Min(counter);

    const res = counter.enforceCaps(BASE + 20 * MIN + 1000);

    expect(res.count).toBe(1);
    expect(res.closed[0]).toMatchObject({
      taskKey: key,
      endReason: "max_duration",
      metered: true,
    });
  });

  it("does not close a task that is still inside the cap", () => {
    const counter = newCounter();
    runningTaskAt19Min(counter);

    const res = counter.enforceCaps(BASE + 19 * MIN + 1000);

    expect(res.count).toBe(0);
    expect(res.notice).toBeNull();
  });

  it("treats the boundary as exclusive: exactly 20 min is not yet over", () => {
    const atBoundary = newCounter();
    runningTaskAt19Min(atBoundary);
    expect(atBoundary.enforceCaps(BASE + 20 * MIN).count).toBe(0);

    const oneMsOver = newCounter();
    runningTaskAt19Min(oneMsOver);
    expect(oneMsOver.enforceCaps(BASE + 20 * MIN + 1).count).toBe(1);
  });

  it("closes on the 150-action cap as well", () => {
    const counter = newCounter({ maxActionsPerTask: 3, maxTaskDurationMs: 999 * MIN });
    const key = "conv1:turn1";
    counter.beginOrContinue(key, { now: BASE }); // actions = 1
    counter.recordAction(key, { now: BASE + 1000 });
    counter.recordAction(key, { now: BASE + 2000 });

    const res = counter.enforceCaps(BASE + 3000);

    expect(res.count).toBe(1);
    expect(res.closed[0].endReason).toBe("max_actions");
  });

  it("leaves an IDLE task alone — idleness is not an overrun", () => {
    const counter = newCounter();
    const key = "conv1:turn1";
    counter.beginOrContinue(key, { now: BASE });

    // 31 min later the unit is outside the follow-up window entirely, but it
    // never overran the cap, so the sweeper must not touch it.
    const res = counter.enforceCaps(BASE + 31 * MIN);

    expect(res.count).toBe(0);
    expect(res.notice).toBeNull();
  });

  it("a pause resets the active clock, so a resumed task is not over its cap", () => {
    const counter = newCounter();
    counter.beginOrContinue("conv1:turn1", { now: BASE });

    // 10 min of silence > pauseResetMs (5 min) => activeSince moves to now.
    expect(counter.enforceCaps(BASE + 10 * MIN).count).toBe(0);
  });

  it("never goes silent: the closure carries a human-readable notice (§5)", () => {
    const counter = newCounter();
    runningTaskAt19Min(counter);

    const res = counter.enforceCaps(BASE + 20 * MIN + 1000);

    expect(res.notice).toBeTruthy();
    expect(typeof res.notice.message).toBe("string");
    expect(res.notice.message.length).toBeGreaterThan(10);
    expect(res.notice.refundable).toBe(true);
    expect(res.notice.endReason).toBe("max_duration");
  });

  it("makes the meter banner populate while the task is still running", () => {
    const counter = newCounter();
    runningTaskAt19Min(counter);

    expect(counter.getStatus(BASE + 19 * MIN).capNotice).toBeNull();

    counter.enforceCaps(BASE + 20 * MIN + 1000);

    const after = counter.getStatus(BASE + 20 * MIN + 1000);
    expect(after.capNotice).toBeTruthy();
    expect(after.capNotice.endReason).toBe("max_duration");
  });

  it("keeps §4's auto-refund working through the swept path", () => {
    const counter = newCounter();
    const key = runningTaskAt19Min(counter);

    expect(counter.getStatus(BASE + 19 * MIN).used).toBe(1);

    counter.enforceCaps(BASE + 20 * MIN + 1000);
    const refund = counter.refundCapped(key, "task_timeout");

    expect(refund.refunded).toBe(1);
    expect(counter.getStatus(BASE + 20 * MIN + 1000).used).toBe(0);
    expect(counter.getStatus(BASE + 20 * MIN + 1000).remaining).toBe(5);
  });

  it("does not refund a Pro (unmetered) task", () => {
    const counter = newCounter();
    const key = runningTaskAt19Min(counter, "conv1:turn1", { unlimited: true });

    const res = counter.enforceCaps(BASE + 20 * MIN + 1000);
    expect(res.count).toBe(1);
    expect(res.closed[0].metered).toBe(false);

    expect(counter.refundCapped(key, "task_timeout").refunded).toBe(0);
  });

  it("is idempotent — a second sweep reports nothing new", () => {
    const counter = newCounter();
    runningTaskAt19Min(counter);

    expect(counter.enforceCaps(BASE + 20 * MIN + 1000).count).toBe(1);
    expect(counter.enforceCaps(BASE + 20 * MIN + 2000).count).toBe(0);
  });

  it("a sweep does not resurrect a notice the user has already acknowledged", () => {
    const counter = newCounter();
    runningTaskAt19Min(counter);

    counter.enforceCaps(BASE + 20 * MIN + 1000);
    counter.ackCapNotice(BASE + 20 * MIN + 1500);

    const again = counter.enforceCaps(BASE + 20 * MIN + 2000);
    expect(again.count).toBe(0);
    expect(again.notice).toBeNull();
  });
});

describe("W150 the lazy path and the sweeper cannot drift", () => {
  it("both agree a 20min+1s unit is over the cap", () => {
    const swept = newCounter();
    runningTaskAt19Min(swept);
    expect(swept.enforceCaps(BASE + 20 * MIN + 1).count).toBe(1);

    const lazy = newCounter();
    runningTaskAt19Min(lazy);
    const next = lazy.beginOrContinue("conv1:turn1", { now: BASE + 20 * MIN + 1 });
    expect(next.charged).toBe(true); // treated as over => a fresh unit
  });

  it("both agree a 19min unit is NOT over the cap", () => {
    const swept = newCounter();
    runningTaskAt19Min(swept);
    expect(swept.enforceCaps(BASE + 19 * MIN + 500).count).toBe(0);

    const lazy = newCounter();
    runningTaskAt19Min(lazy);
    const next = lazy.beginOrContinue("conv1:turn1", { now: BASE + 19 * MIN + 500 });
    expect(next.charged).toBe(false);
    expect(next.action).toBe("reuse");
  });
});

describe("W150 gate passthrough fails open", () => {
  it("returns the counter's report", () => {
    const counter = newCounter();
    runningTaskAt19Min(counter);

    const res = gateWith(counter).enforceCaps(BASE + 20 * MIN + 1000);

    expect(res.count).toBe(1);
    expect(res.closed[0].endReason).toBe("max_duration");
  });

  it("returns an empty report when no counter is bound", () => {
    const res = gateWith(null).enforceCaps(BASE);

    expect(res).toEqual({ closed: [], count: 0, notice: null });
  });

  it("never takes the gate down when the counter throws", () => {
    const gate = gateWith({
      enforceCaps() {
        throw new Error("boom");
      },
    });

    expect(gate.enforceCaps(BASE)).toEqual({ closed: [], count: 0, notice: null });
  });
});

describe("W150 DeepTaskCapWatch", () => {
  it("reports freshly closed units and voices them exactly once", () => {
    const counter = newCounter();
    runningTaskAt19Min(counter);
    const onCap = vi.fn();
    const watch = new DeepTaskCapWatch({ counter, onCap, clock: () => BASE });

    const first = watch.sweep(BASE + 20 * MIN + 1000);
    expect(first.count).toBe(1);
    expect(first.fresh).toHaveLength(1);
    expect(first.notice).toBeTruthy();
    expect(onCap).toHaveBeenCalledTimes(1);
    expect(onCap.mock.calls[0][0].fresh[0].endReason).toBe("max_duration");

    const second = watch.sweep(BASE + 20 * MIN + 2000);
    expect(second.count).toBe(0);
    expect(second.fresh).toHaveLength(0);
    expect(onCap).toHaveBeenCalledTimes(1);
  });

  it("prefers the gate when both are bound", () => {
    const counter = newCounter();
    runningTaskAt19Min(counter);
    const gate = gateWith(counter);
    const spy = vi.spyOn(gate, "enforceCaps");

    new DeepTaskCapWatch({ gate, counter }).sweep(BASE + 20 * MIN + 1000);

    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("is inert when nothing is bound", () => {
    const watch = new DeepTaskCapWatch({});

    expect(() => watch.sweep(BASE)).not.toThrow();
    expect(watch.sweep(BASE).count).toBe(0);
    expect(watch.isRunning()).toBe(false);
    expect(() => watch.start()).not.toThrow();
    expect(watch.isRunning()).toBe(false); // nothing to watch => no timer
  });

  it("starts one timer, not two, and always cleans up", () => {
    const counter = newCounter();
    const watch = new DeepTaskCapWatch({ counter });

    watch.start();
    watch.start();
    expect(watch.isRunning()).toBe(true);

    watch.stop();
    expect(watch.isRunning()).toBe(false);
    expect(() => watch.stop()).not.toThrow();
  });

  it("clamps the interval so it can never spin", () => {
    expect(new DeepTaskCapWatch({ intervalMs: 5 }).intervalMs).toBe(MIN_INTERVAL_MS);
    expect(new DeepTaskCapWatch({ intervalMs: 45000 }).intervalMs).toBe(45000);
    expect(new DeepTaskCapWatch({}).intervalMs).toBe(DEFAULT_CAP_WATCH_INTERVAL_MS);
  });

  it("a throwing target never breaks the caller's tick", () => {
    const onCap = vi.fn();
    const watch = new DeepTaskCapWatch({
      counter: {
        enforceCaps() {
          throw new Error("ledger unreadable");
        },
      },
      onCap,
    });

    const res = watch.sweep(BASE);

    expect(res.count).toBe(0);
    expect(res.error).toContain("ledger unreadable");
    expect(onCap).not.toHaveBeenCalled();
  });
});
