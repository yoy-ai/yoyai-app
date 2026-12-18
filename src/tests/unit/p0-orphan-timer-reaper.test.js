/**
 * [P0 2026-10-29] Orphan timer reaper — fail-first regression test.
 * Fleet incident 2026-10-29: an externally cancelled 10-min heartbeat task
 * kept firing for 167 silent beats because NO code path ever removed
 * in-memory timers for tasks deleted from the store.
 */
import { describe, it, expect, vi } from "vitest";

async function loadScheduler() {
  // CJS module: module.exports = { TaskScheduler } — under vitest interop
  // mod.default may BE the namespace { TaskScheduler }, so try .TaskScheduler first.
  const mod = await import("../../runtime/scheduler/index.js");
  return mod.TaskScheduler || mod.default?.TaskScheduler || mod.default;
}

describe("P0-1 orphan timer reaper (2026-10-29 incident)", () => {
  it("reaper method exists on TaskScheduler prototype", async () => {
    const Scheduler = await loadScheduler();
    expect(typeof Scheduler.prototype._reapOrphanTimers).toBe("function");
  });

  it("clears timers whose task ids are gone from the store", async () => {
    const Scheduler = await loadScheduler();
    const cleared = [];
    const mkHandle = (id) => ({ __id: id });
    const origClearTimeout = global.clearTimeout;
    global.clearTimeout = (h) => cleared.push(h.__id);
    try {
      const s = Object.create(Scheduler.prototype);
      s._timers = new Map([
        ["task-live", mkHandle("task-live")],
        ["task-ghost-1", mkHandle("task-ghost-1")],
        ["task-ghost-2", mkHandle("task-ghost-2")],
      ]);
      s.emit = () => {};
      const tasks = [{ id: "task-live" }, { id: "task-unrelated-monitor" }];

      s._reapOrphanTimers(tasks);

      expect(cleared.sort()).toEqual(["task-ghost-1", "task-ghost-2"]);
      expect(s._timers.size).toBe(1);
      expect(s._timers.has("task-live")).toBe(true);
      expect(s._timers.has("task-ghost-1")).toBe(false);
    } finally {
      global.clearTimeout = origClearTimeout;
    }
  });

  it("no-op when timers map is empty (boot state)", async () => {
    const Scheduler = await loadScheduler();
    const s = Object.create(Scheduler.prototype);
    s._timers = new Map();
    s.emit = () => {};
    expect(() => s._reapOrphanTimers([{ id: "x" }])).not.toThrow();
    expect(s._timers.size).toBe(0);
  });

  it("emits orphan-timers-reaped event when reaping >0", async () => {
    const Scheduler = await loadScheduler();
    const s = Object.create(Scheduler.prototype);
    const events = [];
    s._timers = new Map([["ghost", { id: 1 }]]);
    s.emit = (name, payload) => events.push({ name, payload });
    s._reapOrphanTimers([]);
    expect(events.some((e) => e.name === "orphan-timers-reaped")).toBe(true);
    expect(s._timers.size).toBe(0);
  });
});
