// P3-66 regression pin — [2026-10-29] Hugo fuse-task reminder loop.
//
// Live evidence (Mini1/HugoDay, 2026-10-29): 24× "[Scheduler] ⚠️ executionFn is
// NOT set — task '[fuse] …' fired but cannot execute. Falling back to notifyFn."
// every ~15 min, plus "[Scheduler] store-watch: re-armed 1 externally-added
// task(s)". Root cause: relay-runtime-controllers.js creates a TEMP TaskScheduler
// with notifyFn only, betting the routineAgent swap below replaces+stops it.
// When routineAgent.init is skipped (dataDir unresolved at that instant), the
// swap never runs — the temp stays relay.scheduler forever, unwired. Its
// store-watch re-arms externally-written tasks and fires them with NO
// executionFn: recurring tasks degrade to notifyFn reminders in an infinite
// loop (task never executes, never completes).
//
// Fix under test: the temp scheduler is constructed WITH executionFn. Even if
// it survives un-swapped, fires execute properly; the swap path is unchanged.
"use strict";

const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..", "..");
const F = path.join(REPO, "src", "chatroom", "relay-runtime-controllers.js");
const SRC = fs.readFileSync(F, "utf8");

describe("P3-66: temp relay scheduler is born with an executionFn (Hugo fuse-loop)", () => {
  test("the TaskScheduler constructor call carries executionFn", () => {
    const i = SRC.indexOf("this.scheduler = new TaskScheduler({");
    expect(i).toBeGreaterThan(-1);
    const call = SRC.slice(i, i + 2000);
    expect(call.indexOf("executionFn:")).toBeGreaterThan(-1);
    // and it routes to the relay's canonical scheduled-task executor
    expect(call).toContain("this._executeScheduledTask(task)");
    // ordering: executionFn must be INSIDE the options object (before the closing "})")
    const closeIdx = call.indexOf("});");
    expect(call.indexOf("executionFn:")).toBeLessThan(closeIdx);
  });

  test("the fix cites the incident (audit trail for future archaeology)", () => {
    expect(SRC).toContain("[FIX 2026-10-29 Hugo fuse-loop]");
  });

  test("the swap-and-stop unification path is intact (single-scheduler invariant)", () => {
    const swap = SRC.indexOf("if (routineAgent._scheduler && routineAgent._scheduler !== this.scheduler)");
    expect(swap).toBeGreaterThan(-1);
    const block = SRC.slice(swap, swap + 500);
    expect(block).toContain("this.scheduler?.stop?.()");
    expect(block).toContain("this.scheduler = routineAgent._scheduler");
  });

  test("_executeScheduledTask is defined on the relay prototype (closure target exists)", () => {
    // the constructor closure resolves this._executeScheduledTask at fire time —
    // it lives on ChatroomRelay.prototype via the relay-scheduled-tasks mixin.
    const rst = fs.readFileSync(path.join(REPO, "src", "chatroom", "relay-scheduled-tasks.js"), "utf8");
    expect(rst).toContain("ChatroomRelay.prototype._executeScheduledTask");
  });
});
