"use strict";
/**
 * [OPS scan-success-after-catch remainder — 2026-11-24]
 * Pin: _reportScheduleIdle must not claim an auto-stop it did not perform.
 *
 * Before this, src/tool-handlers/scheduler-tools.js:261 caught a throwing
 * `agent.cancelTask()` with noteSwallowed() and fell straight through to
 *
 *     return { success: true, autoStopped: true, cancelled: false,
 *              message: "⏹ AUTO-STOPPED ... Schedule <id> cancelled." }
 *
 * i.e. the recurring schedule was STILL ARMED while the model/user was told it
 * was cancelled — the exact "catch an error and still return success:true"
 * class. Same lie when cancelTask() returned {success:false} instead of
 * throwing.
 *
 * Contract pinned here:
 *   1. cancelTask throwing  => success:false, autoStopped !== true, no
 *      "cancelled" claim in the message, error names the failure;
 *   2. cancelTask returning {success:false} => same honest failure;
 *   3. the happy path (cancelTask succeeds) still returns success:true with
 *      autoStopped:true — the fix must not break real auto-stops.
 */
import { describe, test, expect } from "vitest";
import { createRequire } from "module";
const require = createRequire(import.meta.url);
const path = require("path");
const MOD = path.resolve(__dirname, "../../tool-handlers/scheduler-tools.js");
const { applySchedulerMixin } = require(MOD);

function makeExecutor({ cancelMode = "ok", idleStreak = 2, threshold = 3 } = {}) {
  process.env.YOY_IDLE_AUTOSTOP_THRESHOLD = String(threshold);
  const calls = { updateTask: [], cancelTask: [] };
  const store = {
    getTasks: () => [{ id: "t1", status: "ACTIVE", idleStreak }],
    updateTask: (id, patch) => {
      calls.updateTask.push({ id, patch });
      return { id, ...patch };
    },
  };
  const agent = {
    _scheduler: { store },
    cancelTask: (id) => {
      calls.cancelTask.push(id);
      if (cancelMode === "throw") throw new Error("EACCES: cancel refused for t1");
      if (cancelMode === "false") return { success: false, error: "scheduler store locked" };
      return { success: true };
    },
  };

  function ToolExecutor() {}
  ToolExecutor.prototype._getRoutineAgent = () => agent;
  applySchedulerMixin(ToolExecutor);
  return { exec: new ToolExecutor(), calls };
}

describe("_reportScheduleIdle — auto-stop truthfulness", () => {
  test("cancelTask THROWS: no success:true, no cancelled claim (regression pin)", async () => {
    const { exec, calls } = makeExecutor({ cancelMode: "throw" });
    const res = await exec._reportScheduleIdle("t1", "nothing left to do");

    expect(calls.cancelTask).toEqual(["t1"]); // the auto-stop WAS attempted
    // the named assertion: a failed cancel must not be sold as success
    expect(res.success).toBe(false);
    expect(res.autoStopped).not.toBe(true);
    expect(String(res.message || "")).not.toMatch(/cancelled/i);
    expect(String(res.error || "")).toMatch(/cancel/i);
    expect(res.job_id).toBe("t1");
  });

  test("cancelTask returns {success:false}: same honest failure", async () => {
    const { exec } = makeExecutor({ cancelMode: "false" });
    const res = await exec._reportScheduleIdle("t1", "nothing left to do");

    expect(res.success).toBe(false);
    expect(res.autoStopped).not.toBe(true);
    expect(String(res.message || "")).not.toMatch(/cancelled/i);
  });

  test("happy path: real auto-stop still returns success:true + autoStopped:true", async () => {
    const { exec, calls } = makeExecutor({ cancelMode: "ok" });
    const res = await exec._reportScheduleIdle("t1", "nothing left to do");

    expect(calls.cancelTask).toEqual(["t1"]);
    expect(res.success).toBe(true);
    expect(res.autoStopped).toBe(true);
    expect(res.cancelled).toBe(true);
    expect(res.idleStreak).toBe(3);
  });

  test("below threshold: idle tick still recorded as success (unchanged)", async () => {
    const { exec } = makeExecutor({ idleStreak: 0, threshold: 3 });
    const res = await exec._reportScheduleIdle("t1", "still working");

    expect(res.success).toBe(true);
    expect(res.autoStopped).toBe(false);
    expect(res.idleStreak).toBe(1);
  });
});
