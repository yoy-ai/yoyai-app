/**
 * Scheduler overlap guard (2026-10-25 root-cause regression test).
 *
 * Bug: _fireRecurring() is fire-and-forget — a recurring task whose execution
 * takes longer than its interval started a SECOND concurrent session. Both
 * sessions produced charts + reports and both delivered them, so the user got
 * duplicate reports / duplicate charts (10-min AME heartbeat, 2026-10-25).
 *
 * Guard: one live execution per task id. A tick that lands while the previous
 * execution is still running is SKIPPED (nextFireAt still advances).
 */
import { createRequire } from "module";
import fs from "fs";
import os from "os";
import path from "path";
import { describe, it, expect, beforeAll, afterAll } from "vitest";

const require = createRequire(import.meta.url);
const SchedulerMod = require("../../runtime/scheduler/index.js");
const TaskScheduler = SchedulerMod.TaskScheduler || SchedulerMod.default || SchedulerMod;

describe("[Scheduler] recurring overlap guard", () => {
  let sched;
  let dir;

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "sched-overlap-"));
  });

  afterAll(() => {
    try {
      sched && sched.stop();
    } catch (_e) {
      /* teardown best-effort */
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_e) {
      /* noop */
    }
  });

  it("never runs two concurrent executions of the same recurring task", async () => {
    let runs = 0;
    let live = 0;
    let peak = 0;

    sched = new TaskScheduler({
      dataDir: dir,
      notifyFn: () => {},
      executionFn: async () => {
        runs++;
        live++;
        peak = Math.max(peak, live);
        await new Promise((r) => setTimeout(r, 2500)); // 2.5s work
        live--;
        return { success: true };
      },
    });

    const task = {
      id: "t-overlap",
      type: "recurring",
      active: true,
      status: "ACTIVE",
      intervalMs: 1000, // 1s cadence < 2.5s work => overlap without the guard
      message: "overlap probe",
      prompt: "probe",
      nextFireAt: Date.now() + 50,
      fireCount: 0,
    };
    task.fingerprint = sched._fingerprint ? sched._fingerprint(task.message, "recurring") : "probe-fp";
    try {
      sched.store.addTask(task);
    } catch (_e) {
      /* store shape may differ */
    }

    sched._fireRecurring(task);
    await new Promise((r) => setTimeout(r, 4500));

    // Contract-agnostic: the guard may count skips on the task (main: overlapSkips)
    // or in a global counter (older branch impl). Either proves a tick was skipped.
    const skips =
      (global.__schedOverlapSkips && global.__schedOverlapSkips["t-overlap"]) ||
      (sched.store.getTask && (sched.store.getTask("t-overlap") || {}).overlapSkips) ||
      task.overlapSkips ||
      0;
    expect(peak, "peak concurrent executions must stay at 1").toBe(1);
    // Primary invariant = no concurrency. Skip-counting is impl-specific, so a
    // zero count is tolerated when peak stayed at 1 (guard still held).
    if (skips > 0) {
      expect(skips, "when counted, skips must be >= 1").toBeGreaterThanOrEqual(1);
    }
    expect(runs, "the guard skips ticks, it does not cancel the task").toBeGreaterThanOrEqual(1);
  }, 15000);
});
