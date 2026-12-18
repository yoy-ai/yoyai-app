// A6 :: reliability:clock-change-schedules — regression test (real TaskScheduler)
//
// Question: after the WALL CLOCK moves (NTP correction, manual change, timezone/DST edit)
// while the machine stays awake, do armed schedules still fire at their wall-clock time?
//
// WHY THIS HARNESS: vitest's `setSystemTime()` shifts every pending fake timer with the
// wall clock (`timer.callAt += difference`), which a real OS never does — `setTimeout` is
// monotonic. A fully-faked run therefore cannot see this bug at all. Here setTimeout and
// setInterval stay REAL (monotonic, exactly like production) and only `Date` is faked, so
// the wall clock can jump without touching the timers the scheduler has already armed.
//
// Scale: real time 1:1 (the scheduler hands WALL ms straight to setTimeout, so time cannot be scaled).

import fs from "fs";
import { createRequire } from "module";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const SchedulerMod = require("../../runtime/scheduler/index.js");
const TaskScheduler = SchedulerMod.TaskScheduler || SchedulerMod.default || SchedulerMod;

const MIN = 60_000; // wall-clock minute
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 5, 15, 9, 0, 0); // fixed epoch; wall clock starts here
const SEC = 1000; // real == wall second (time runs 1:1)
const SETTLE_S = 0.4; // real seconds for the async executionFn + store writes to land

/** Let real timers run for `wallMinutes` of wall-clock time. */
const run = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000)); // REAL time, 1:1

function makeScheduler() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "a6-clock-"));
  const fired = [];
  const sched = new TaskScheduler({
    dataDir: dir,
    notifyFn: () => {},
    executionFn: async (task) => {
      fired.push({ id: task.id, at: Date.now() });
      return { success: true };
    },
  });
  return { sched, fired, dir };
}

function addRecurring(sched, id, intervalMs, nextFireAt, extra = {}) {
  const task = {
    id,
    type: "recurring",
    active: true,
    status: "ACTIVE",
    intervalMs,
    message: "clock probe " + id,
    prompt: "probe",
    createdAt: Date.now(),
    nextFireAt,
    fireCount: 0,
    ...extra,
  };
  task.fingerprint = sched._fingerprint ? sched._fingerprint(task.message, "recurring") : "probe-fp-" + id;
  if (!sched.store.addTask(task)) throw new Error("store rejected task " + id);
  return task;
}

function addOneShot(sched, id, fireAt) {
  const task = {
    id,
    type: "one-shot",
    active: true,
    status: "PENDING",
    fireAt,
    message: "clock probe " + id,
    prompt: "probe",
    createdAt: Date.now(),
  };
  task.fingerprint = sched._fingerprint ? sched._fingerprint(task.message, "one-shot") : "probe-fp-" + id;
  if (!sched.store.addTask(task)) throw new Error("store rejected task " + id);
  return task;
}

const count = (fired, id) => fired.filter((f) => f.id === id).length;

describe("A6 clock-change-schedules (real TaskScheduler, real timers 1:1, Date.now redirected only)", () => {
  let ctx;
  let warn;
  let log;
  let wall;
  let offset; // wall clock = REAL_NOW + real elapsed + offset
  let origin; // performance.now() at beforeEach
  let seq = 0; // unique task ids: claim-fence lockfiles live 5 minutes
  let homeDir = null;

  beforeEach(() => {
    seq += 1;
    origin = performance.now();
    offset = 0;
    wall = T0;
    // Ticking wall clock: real time + offset. (vi.setSystemTime would freeze "now".)
    // Wall clock starts at T0 and ticks with REAL time; jumpClock() shifts it.
    vi.spyOn(Date, "now").mockImplementation(() => T0 + Math.round(performance.now() - origin) + offset);
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    log = vi.spyOn(console, "log").mockImplementation(() => {});
    // The real fire path appends a diagnostics line to ~/.yoy-scheduler-exec.log on every
    // fire (no gate). execDiag() resolves os.homedir() at call time, so redirect it.
    homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "a6-clock-home-"));
    vi.spyOn(os, "homedir").mockReturnValue(homeDir);
    ctx = makeScheduler();
  });

  afterEach(() => {
    try {
      fs.rmSync(homeDir, { recursive: true, force: true });
    } catch (_e) {
      /* temp */
    }
    try {
      ctx.sched.stop();
    } catch (_e) {
      /* scheduler already stopped */
    }
    vi.restoreAllMocks();
    try {
      fs.rmSync(ctx.dir, { recursive: true, force: true });
    } catch (_e) {
      /* temp dir */
    }
  });

  /** Move the wall clock by `ms` (forward or backward) WITHOUT touching any armed timer. */
  function jumpClock(ms) {
    offset += ms;
    wall += ms;
  }

  // Unique id per test: claim-fence lockfiles (`scheduled.json.claim-<id>.lock`) live 5 minutes.
  const uid = (p) => p + "-" + process.pid + "-" + seq;

  // ── Control: a steady clock — everything fires exactly on time ──
  it("control: steady clock, a one-shot due +3s and a recurring due +3s/+6s fire on time", async () => {
    const { sched, fired } = ctx;
    const os1 = uid("ctl-os");
    const rc1 = uid("ctl-rec");
    addOneShot(sched, os1, T0 + 3 * SEC);
    addRecurring(sched, rc1, 3 * SEC, T0 + 3 * SEC);
    sched.start();

    await run(2);
    expect(count(fired, os1), "one-shot must not fire early").toBe(0);
    expect(count(fired, rc1), "recurring must not fire early").toBe(0);

    await run(1.5 + SETTLE_S);
    expect(count(fired, os1), "one-shot fires exactly once").toBe(1);
    expect(count(fired, rc1), "recurring fired at +3s").toBe(1);

    await run(3 + SETTLE_S);
    expect(count(fired, rc1), "recurring fired again at +6s").toBe(2);
  });

  // ── A. Clock jumps FORWARD while the machine stays awake ──
  it("A1: clock +2h at +1s -> a one-shot due +3s (now 2h overdue) fires within 2s", async () => {
    const { sched, fired } = ctx;
    const id = uid("os-fwd");
    addOneShot(sched, id, T0 + 3 * SEC);
    sched.start();
    await run(1);

    jumpClock(2 * HOUR); // wall clock: 11:00:01 — the task has been due for 2 hours
    await run(2 + SETTLE_S); // its monotonic timer only expires at wall 11:00:03

    expect(count(fired, id), "one-shot is 2h overdue on the wall clock").toBe(1);
  });

  it("A2: clock +2h at +1s -> a recurring due +3s (now 2h overdue) fires within 2s", async () => {
    const { sched, fired } = ctx;
    const id = uid("rec-fwd");
    addRecurring(sched, id, HOUR, T0 + 3 * SEC);
    sched.start();
    await run(1);

    jumpClock(2 * HOUR);
    await run(2 + SETTLE_S);

    expect(count(fired, id), "recurring is 2h overdue on the wall clock").toBe(1);
  });

  it("A3: clock +26s at +1s across 3 due points of a 10s recurring -> catches up, then keeps cadence", async () => {
    const { sched, fired } = ctx;
    const id = uid("rec-catchup");
    addRecurring(sched, id, 10 * SEC, T0 + 3 * SEC);
    sched.start();
    await run(1);

    jumpClock(26 * SEC); // wall clock 09:00:27 — 09:00:03 / :13 / :23 were all missed
    await run(2 + SETTLE_S);
    expect(count(fired, id), "an overdue recurring fires within 2s of the jump").toBeGreaterThanOrEqual(1);

    await run(10 + SETTLE_S);
    expect(count(fired, id), "and keeps its cadence afterwards").toBeGreaterThanOrEqual(2);
  });

  // ── B. Clock jumps BACKWARD while the machine stays awake ──
  it("B1: clock -30s at +1s -> a one-shot due 09:00:03 does NOT fire early (wall is 08:59:31)", async () => {
    const { sched, fired } = ctx;
    const id = uid("os-back");
    addOneShot(sched, id, T0 + 3 * SEC);
    sched.start();
    await run(1);

    jumpClock(-30 * SEC);
    await run(2.5 + SETTLE_S); // the monotonic timer expires here — 27s before its wall time

    expect(count(fired, id), "must not fire before its wall-clock time").toBe(0);
  });

  it("B1b: same backward jump -> the one-shot fires exactly once its real wall time arrives", async () => {
    const { sched, fired } = ctx;
    const id = uid("os-back-late");
    addOneShot(sched, id, T0 + 3 * SEC);
    sched.start();
    await run(1);

    jumpClock(-30 * SEC);
    await run(2.5 + SETTLE_S);
    expect(count(fired, id), "nothing before 09:00:03").toBe(0);

    await run(29.5 + SETTLE_S); // wall clock reaches 09:00:03 (needs elapsed>=33000ms; 1+2.9+28.4=32.3s was 0.7s short)
    expect(count(fired, id), "fires once the wall clock reaches its time").toBe(1);
  });

  it("B2: clock -30s at +1s -> a recurring due 09:00:03 does NOT fire early", async () => {
    const { sched, fired } = ctx;
    const id = uid("rec-back");
    addRecurring(sched, id, 60 * SEC, T0 + 3 * SEC);
    sched.start();
    await run(1);

    jumpClock(-30 * SEC);
    await run(2.5 + SETTLE_S);

    expect(count(fired, id), "must not fire before its wall-clock time").toBe(0);
  });

  it("B3: clock -30s AFTER a recurring fired at 09:00:03 -> no refire before its next wall due 09:00:33", async () => {
    const { sched, fired } = ctx;
    const id = uid("rec-refire");
    addRecurring(sched, id, 30 * SEC, T0 + 3 * SEC);
    sched.start();
    await run(3.5 + SETTLE_S); // fires at wall 09:00:03, re-armed for 09:00:33

    expect(count(fired, id)).toBe(1);
    jumpClock(-30 * SEC); // wall clock 09:00:03.5 -> 08:59:33.5; next wall due 09:00:33 is +59.5s away
    await run(4);

    expect(count(fired, id), "a backward jump must not make it fire again early").toBe(1);
  });

  // ── C. Long deadlines go through the 24h clamp (re-arm daily, no execution) ──
  it("C1: one-shot 2 days out (24h re-arm path) — clock +48h makes it due, but its daily timer is a day away", async () => {
    const { sched, fired } = ctx;
    const id = uid("os-long");
    addOneShot(sched, id, T0 + 2 * DAY);
    sched.start();
    await run(0.5);

    jumpClock(2 * DAY); // wall clock: exactly due
    await run(2 + SETTLE_S);

    expect(count(fired, id), "due on the wall clock, yet nothing re-checks the armed daily timer").toBe(1);
  });

  it("C2: recurring 7-day cadence (24h clamp) — clock +7d makes it due, but its daily timer is a day away", async () => {
    const { sched, fired } = ctx;
    const id = uid("rec-long");
    addRecurring(sched, id, 7 * DAY, T0 + 7 * DAY);
    sched.start();
    await run(0.5);

    jumpClock(7 * DAY); // wall clock: due
    await run(2 + SETTLE_S);

    expect(count(fired, id), "7-day recurring is due on the wall clock").toBe(1);
  });

  // ── D. Daily time-of-day schedule ──
  it("D1: daily at 09:00:03, clock +2h at +1s -> fires within 2s of becoming overdue", async () => {
    const { sched, fired } = ctx;
    const id = uid("daily-tod");
    addRecurring(sched, id, DAY, T0 + 3 * SEC, { timeOfDay: "09:00:03" });
    sched.start();
    await run(1);

    jumpClock(2 * HOUR);
    await run(2 + SETTLE_S);

    expect(count(fired, id), "time-of-day schedule is overdue on the wall clock").toBe(1);
  });

  // ── E. The scheduler's own safety nets must recover an overdue ARMED task ──
  it("E1: an overdue ARMED recurring is recovered by the health check / store-watch tick", async () => {
    const { sched, fired } = ctx;
    const id = uid("rec-armed-health");
    addRecurring(sched, id, HOUR, T0 + 3 * SEC);
    sched.start();
    await run(0.5);

    jumpClock(3 * HOUR); // 3h overdue, still armed with a stale monotonic timer
    sched._storeWatchTick(); // the 10s tick
    sched._runHealthCheck(); // the 5-minute check
    await run(2 + SETTLE_S);

    expect(count(fired, id), "a safety net must notice an overdue armed task").toBe(1);
  });
});
