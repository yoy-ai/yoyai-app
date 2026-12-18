// tier1-turnchain.test.js — verifies the P1 turn-wrapper actually drives the
// crash-recovery chain end to end, plus the bounded-history leak guard.
// Regression guard for: start()/recordStep()/complete() wiring, prune cap,
// concurrency fallback in _writeCheckpoint, and never-auto-replay semantics.
import { describe, test, expect, beforeEach, afterEach } from "vitest";
import os from "os";
import fs from "fs";
import path from "path";

const { tracker, TaskStateTracker } = require("../../task-state");

let tmpDataDir;

beforeEach(() => {
  tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tier1-turnchain-"));
  tracker._dataDir = tmpDataDir;
  tracker._tasks.clear();
  tracker._active = null;
  tracker._bootTime = Date.now();
  tracker.init(tmpDataDir);
});

afterEach(() => {
  try {
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  } catch (e) {
    // Best-effort temp-dir cleanup: a leftover dir must not fail the suite.
    console.warn("[tier1-turnchain] tmp cleanup failed:", e.message);
  }
});

describe("P1 turn-wrapper drives the checkpoint chain", () => {
  test("start → recordStep → complete produces a bounded checkpoint then a clear marker", () => {
    tracker.start("turn-a", "do the thing");
    const active = tracker.getActive();
    expect(active).toBeTruthy();
    expect(active.id).toBe("turn-a");

    // tool-executor records via getActive().id — prove that path resolves
    tracker.recordStep(active.id, "shell_exec", { cmd: "ls" }, { success: true });
    tracker.recordStep(active.id, "edit_file", { f: "x" }, { success: true, path: "/x" });
    expect(tracker.get("turn-a").stepsAttempted.length).toBe(2);
    expect(tracker.get("turn-a").state).toBe("running");

    tracker.complete("turn-a");
    expect(tracker.get("turn-a").state).toBe("success");
    expect(tracker._active).toBeNull();

    const file = path.join(tmpDataDir, "system", "turn-checkpoint.json");
    const cp = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(cp.taskId).toBeNull(); // clear marker — completed turns are not crashes
  });

  test("failed edit marks the turn partial and records the unresolved step", () => {
    tracker.start("turn-b", "fix bug");
    tracker.recordStep("turn-b", "read_file", { f: "a" }, { success: true });
    tracker.recordStep("turn-b", "edit_file", { f: "a" }, { success: false, error: "boom" });
    tracker.complete("turn-b");
    const t = tracker.get("turn-b");
    expect(t.state).toBe("partial");
    expect(t.unresolved.length).toBe(1);
    expect(t.unresolved[0].tool).toBe("edit_file");
  });
});

describe("bounded in-memory history (leak guard)", () => {
  test("completed tasks are pruned beyond MAX_RETAINED_TASKS", () => {
    for (let i = 0; i < 60; i++) {
      tracker.start("t" + i, "task " + i);
      tracker.recordStep("t" + i, "shell_exec", {}, { success: true });
      tracker.complete("t" + i);
    }
    expect(tracker._tasks.size).toBeLessThanOrEqual(50);
    // the most recent ones survive, the oldest are gone
    expect(tracker.get("t59")).toBeTruthy();
    expect(tracker.get("t0")).toBeFalsy();
  });

  test("pruning never drops the currently running task", () => {
    for (let i = 0; i < 55; i++) {
      tracker.start("c" + i, "task");
      tracker.complete("c" + i);
    }
    tracker.start("live-now", "long running");
    tracker.complete("c999"); // no-op, unknown id
    expect(tracker.get("live-now")).toBeTruthy();
    expect(tracker._active).toBe("live-now");
  });
});

describe("concurrent topics — checkpoint never misses a live turn", () => {
  test("a finished tracked task falls back to another running task", () => {
    tracker.start("topicA", "job A");
    tracker.start("topicB", "job B");
    // A finishes out of order while B is still running
    tracker.complete("topicA");
    // force a checkpoint write; active is now null but B must still be captured
    tracker.recordStep("topicB", "shell_exec", {}, { success: true });
    const cp = JSON.parse(fs.readFileSync(path.join(tmpDataDir, "system", "turn-checkpoint.json"), "utf8"));
    expect(cp.taskId).toBe("topicB");
    expect(cp.state).toBe("running");
  });
});

describe("crash recovery semantics remain intact", () => {
  test("a stale running checkpoint is recovered but never auto-replayed", () => {
    tracker.start("crashed-1", "was mid-flight");
    tracker.recordStep("crashed-1", "shell_exec", {}, { success: true });
    // simulate boot 2 minutes AFTER the checkpoint was written
    tracker._bootTime = Date.now() + 120000;
    const crashed = tracker.recoverCrashedTurn();
    expect(crashed).toBeTruthy();
    expect(crashed.taskId).toBe("crashed-1");
    expect(crashed.crashed).toBe(true);
    // recovery is report-only: the task is still exactly where it was
    expect(tracker.get("crashed-1").state).toBe("running");
    expect(tracker.get("crashed-1").stepsAttempted.length).toBe(1);
  });

  test("a checkpoint newer than boot is not misreported as a crash", () => {
    tracker.start("fresh-1", "still going");
    expect(tracker.recoverCrashedTurn()).toBeNull();
  });
});
