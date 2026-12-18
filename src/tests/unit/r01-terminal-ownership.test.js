"use strict";
const { TaskStateTracker } = require("../../task-state");

describe("R01 terminal ownership regression", () => {
  test("completed async context does not adopt a newer task", async () => {
    const tracker = new TaskStateTracker();
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    tracker.start("old");
    const work = tracker.runTurn("old", async () => {
      await gate;
      const task = tracker.getActive();
      if (task) tracker.recordStep(task.id, "synthetic-late-result", {}, { success: true });
      return tracker.getActiveId();
    });
    tracker.complete("old");
    tracker.start("new");
    release();
    expect(await work).toBeNull();
    expect(tracker.get("new").stepsAttempted).toEqual([]);
    expect(tracker.getActiveId()).toBe("new");
  });
  test("terminal checkpoint remains immutable under direct late steps", () => {
    const tracker = new TaskStateTracker();
    tracker.start("old");
    tracker.complete("old");
    const before = JSON.stringify(tracker.get("old"));
    const persist = vi.spyOn(tracker, "_writeCheckpoint");
    tracker.recordStep("old", "late", {}, { success: false, error: "synthetic" });
    expect(JSON.stringify(tracker.get("old"))).toBe(before);
    expect(persist).not.toHaveBeenCalled();
  });
  test("missing context stays isolated and live context still overrides legacy fallback", async () => {
    const tracker = new TaskStateTracker();
    tracker.start("one");
    tracker.start("two");
    expect(await tracker.runTurn("missing", async () => tracker.getActiveId())).toBeNull();
    expect(await tracker.runTurn("one", async () => tracker.getActiveId())).toBe("one");
    expect(tracker.getActiveId()).toBe("two");
  });
});
