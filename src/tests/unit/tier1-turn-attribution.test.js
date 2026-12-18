// tier1-turn-attribution.test.js — P1: concurrent-turn attribution.
//
// Why this exists: the original turn wrapper decided "nested vs new turn"
// with a shared instance counter (_turnDepth). Scheduled tasks call
// global.YAR.run() from a timer, so a scheduled task firing during a user
// turn was treated as *nested* → it got no task id, no checkpoint, and its
// steps were dropped. Attribution is now decided by the ASYNC CONTEXT
// (AsyncLocalStorage), so each concurrent turn owns its own task.
import { describe, test, expect, beforeEach, afterEach } from "vitest";
import os from "os";
import fs from "fs";
import path from "path";

const { tracker, TaskStateTracker } = require("../../task-state");

// Single owner for "this turn is live, let the other one become live too":
// a two-party latch. sleep(n) was a guess at how long the other turn needed;
// the latch knows, so the overlap stops depending on elapsed milliseconds.
function startLatch(parties) {
  let remaining = parties;
  let open;
  const opened = new Promise((r) => {
    open = r;
  });
  return {
    arrive() {
      remaining -= 1;
      if (remaining === 0) open();
    },
    settled() {
      return remaining === 0 ? Promise.resolve() : opened;
    },
  };
}

// Single owner for "cross an await boundary while staying inside the turn".
// A macrotask tick, not a delay: context inheritance is the thing under test.
const yieldTick = () => new Promise((r) => setImmediate(r));

let tmpDataDir;

// Single owner for "a tracker with empty history pointed at this dir": the five
// reset steps are one rule, not five call-site chores.
function resetTracker(t, dataDir) {
  t._dataDir = dataDir;
  t._tasks.clear();
  t._active = null;
  t._bootTime = Date.now();
  t.init(dataDir);
  return t;
}

beforeEach(() => {
  tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "tier1-attr-"));
  resetTracker(tracker, tmpDataDir);
});

afterEach(() => {
  try {
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  } catch (e) {
    // A failed temp cleanup must not mask the assertion that already failed;
    // report it once, bounded, instead of swallowing it.
    console.warn("[tier1-turn-attribution] tmp cleanup failed:", e && e.code);
  }
});

describe("P1 turn attribution — async context binding", () => {
  test("outside any turn, getActiveId() falls back to the last-started task", () => {
    tracker.start("solo", "x");
    expect(tracker.getActiveId()).toBe("solo");
    expect(tracker.getActive().id).toBe("solo");
  });

  test("runTurn binds the id and returns the callback value", async () => {
    tracker.start("turn-v");
    const seen = await tracker.runTurn("turn-v", async () => tracker.currentTurnId());
    expect(seen).toBe("turn-v");
    tracker.start("turn-v2");
    expect(await tracker.runTurn("turn-v2", async () => 42)).toBe(42);
    expect(tracker.currentTurnId()).toBeNull(); // context unwound
  });

  test("runTurn propagates rejection and still unwinds the context", async () => {
    await expect(
      tracker.runTurn("turn-err", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(tracker.currentTurnId()).toBeNull();
  });

  test("nested async work inherits the enclosing turn (cascade retry reuses one task)", async () => {
    let inner = null;
    let outer = null;
    await tracker.runTurn("turn-n", async () => {
      tracker.start("turn-n");
      outer = tracker.currentTurnId();
      // simulate a cascade retry: this.run() deep inside tool execution
      inner = await (async () => {
        await yieldTick();
        return tracker.currentTurnId();
      })();
    });
    expect(outer).toBe("turn-n");
    expect(inner).toBe("turn-n");
  });

  test("a finished turn stops looking nested (stale context is ignored)", async () => {
    await tracker.runTurn("turn-f", async () => {
      tracker.start("turn-f");
      tracker.complete("turn-f"); // finished inside its own scope
      expect(tracker.currentTurnId()).toBeNull(); // no longer "live"
      expect(tracker.getActiveId()).toBeNull();
    });
  });

  // Single owner for "start a turn, hold it open, record one step" — A and B
  // were the same five steps copied twice with three unexplained magic delays.
  function openTurn(id, message, tool, seen, latch) {
    return tracker.runTurn(id, async () => {
      tracker.start(id, message);
      latch.arrive(); // this turn is live and holding its own context
      await latch.settled(); // suspend until the other turn is live too
      await yieldTick(); // one macrotask boundary, still inside this turn
      tracker.recordStep(tracker.getActive().id, tool, {}, { success: true });
      seen[id] = tracker.getActive().id;
    });
  }

  test("CONCURRENT turns each record their OWN steps", async () => {
    const seen = {};
    const latch = startLatch(2); // both turns must be live before either records
    await Promise.all([
      openTurn("turn-A", "user message in flight", "a_tool", seen, latch),
      openTurn("turn-B", "scheduled task fired", "b_tool", seen, latch),
    ]);

    // Each context resolved to its own task.
    expect(seen["turn-A"]).toBe("turn-A");
    expect(seen["turn-B"]).toBe("turn-B");
    // ...and therefore each task owns exactly its own step (no cross-leak).
    expect(tracker.get("turn-A").stepsAttempted.map((s) => s.tool)).toEqual(["a_tool"]);
    expect(tracker.get("turn-B").stepsAttempted.map((s) => s.tool)).toEqual(["b_tool"]);
  });

  test("completing one turn does not erase a concurrent running turn's checkpoint", () => {
    tracker.start("turn-A", "A");
    tracker.recordStep("turn-A", "a", {}, { success: true });
    tracker.start("turn-B", "B");
    tracker.recordStep("turn-B", "b", {}, { success: true });

    tracker.complete("turn-A"); // A finishes while B is still running

    const cp = JSON.parse(fs.readFileSync(path.join(tmpDataDir, "system", "turn-checkpoint.json"), "utf8"));
    expect(cp.taskId).toBe("turn-B");
    expect(cp.state).toBe("running");
    expect(tracker.get("turn-B").state).toBe("running");
  });

  test("bounded history never prunes a running task", () => {
    for (let i = 0; i < 60; i++) {
      tracker.start("done-" + i);
      tracker.complete("done-" + i);
    }
    tracker.start("live-task");
    tracker._pruneTasks();
    expect(tracker.get("live-task")).toBeTruthy();
    expect(tracker._tasks.size).toBeLessThanOrEqual(51);
  });

  test("two independent trackers keep independent async contexts", async () => {
    const t2 = resetTracker(new TaskStateTracker(), tmpDataDir);
    tracker.start("ctx-1");
    t2.start("ctx-2");
    const a = await tracker.runTurn("ctx-1", async () => tracker.currentTurnId());
    const b = await t2.runTurn("ctx-2", async () => t2.currentTurnId());
    expect(a).toBe("ctx-1");
    expect(b).toBe("ctx-2");
    expect(tracker.currentTurnId()).toBeNull();
    expect(t2.currentTurnId()).toBeNull();
  });
});
