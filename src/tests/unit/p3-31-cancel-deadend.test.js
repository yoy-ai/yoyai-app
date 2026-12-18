/**
 * [P3-31 2026-10-27 fleet audit] Cancelling a task that is already gone must not
 * be a dead end.
 *
 * Fleet evidence:
 *   2026-10-27T07:38:28Z  Brian  cancel mvog5gwb-7uh5j0fu → "Task not found: mvog5gwb-7uh5j0fu"
 *   2026-10-27T07:45:34Z  Brian  cancel mvog5gwb-7uh5j0fu → same string (retry, 7 min later)
 *   2026-10-25T10:24:00Z  Brian  cancel mvjmudx3-j4rsnxjm → same string
 * The task HAD been cancelled out-of-band ~1 minute earlier (store mtime 18:37
 * local, first failed call 18:38) — so the scheduler was right, but the message
 * told the agent nothing: not why, not which ids are valid, not what to do next.
 * The only apparent next step is to retry the same call → white turn.
 *
 * Fix: one chokepoint (`RoutineAgent.cancelTask`) now returns `reason`,
 * `activeIds`, and copy that says the id is gone + lists live ids + names
 * `manage_schedule {action:"list"}`. Both tool paths inherit it.
 */
import { describe, it, expect } from "vitest";
import path from "path";

const ROOT = path.resolve(__dirname, "../../..");
const { routineAgent } = require(path.join(ROOT, "src/runtime/routine-agent/index.js"));
const proto = Object.getPrototypeOf(routineAgent);

function fakeAgent({ tasks = [], monitors = [], cancelResult } = {}) {
  // Inherit the real prototype: the point of the fix is that the helper methods
  // live next to cancelTask, so the fake must exercise them, not bypass them.
  const agent = Object.create(proto);
  agent._ready = true;
  agent._scheduler = {
    listAll: () => ({ tasks, monitors, queue: [] }),
    cancelTask: (id) => cancelResult || { success: false, error: "Task not found: " + id },
  };
  return agent;
}

describe("P3-31 cancel-not-found is actionable", () => {
  it("explains the id is already gone (not a typo) and forbids retrying", () => {
    const agent = fakeAgent({ tasks: [{ id: "mvp3w0vy-lk3fm2cs" }] });
    const r = proto.cancelTask.call(agent, "mvog5gwb-7uh5j0fu");
    expect(r.success).toBe(false);
    expect(r.reason).toBe("not_found");
    expect(r.taskId).toBe("mvog5gwb-7uh5j0fu");
    expect(r.error).toMatch(/already fired|cancelled/);
    expect(r.error).toMatch(/Do NOT retry this id/);
    // the old dead-end string on its own is NOT enough
    expect(r.error).not.toBe("Task not found: mvog5gwb-7uh5j0fu");
    expect(r.error.length).toBeGreaterThan(60);
  });

  it("lists the ids that ARE still scheduled, so the agent can act", () => {
    const agent = fakeAgent({
      tasks: [{ id: "mvkkbxy0-5s98vecc" }, { id: "mvpten4j-pn64of1s" }],
      monitors: [{ id: "mvm1aa-11112222" }],
    });
    const r = proto.cancelTask.call(agent, "mvog5gwb-7uh5j0fu");
    expect(r.activeIds).toEqual(["mvkkbxy0-5s98vecc", "mvpten4j-pn64of1s", "mvm1aa-11112222"]);
    expect(r.error).toContain("mvkkbxy0-5s98vecc");
    expect(r.error).toContain("mvm1aa-11112222");
    expect(r.error).toMatch(/manage_schedule/);
  });

  it("says so plainly when nothing is scheduled (empty store)", () => {
    const r = proto.cancelTask.call(fakeAgent({}), "gone-id");
    expect(r.activeIds).toEqual([]);
    expect(r.error).toMatch(/No tasks are scheduled right now/);
  });

  it("caps the id list so a full store cannot flood the context", () => {
    const tasks = Array.from({ length: 25 }, (_, i) => ({ id: "task-" + i }));
    const r = proto.cancelTask.call(fakeAgent({ tasks }), "gone-id");
    expect(r.error).toContain("(+15 more)");
    expect(r.activeIds.length).toBe(25);
  });

  it("survives a broken store without throwing (cancel still reports the miss)", () => {
    const agent = Object.create(proto);
    agent._ready = true;
    agent._scheduler = {
      listAll: () => {
        throw new Error("store unreadable");
      },
      cancelTask: (id) => ({ success: false, error: "Task not found: " + id }),
    };
    const r = proto.cancelTask.call(agent, "gone-id");
    expect(r.success).toBe(false);
    expect(r.activeIds).toEqual([]);
    expect(r.error).toMatch(/Task not found: gone-id/);
  });

  it("does not touch the success path (a real cancel still reports success)", () => {
    const agent = fakeAgent({ cancelResult: { success: true, kind: "task" } });
    const r = proto.cancelTask.call(agent, "mvp3w0vy-lk3fm2cs");
    expect(r.success).toBe(true);
    expect(r.error).toBeUndefined();
  });

  it("keeps the not-ready guard unchanged strings", () => {
    const r = proto.cancelTask.call(Object.create(proto), "x");
    expect(r.success).toBe(false);
    expect(r.error).toBe("RoutineAgent not initialized");
  });
});

describe("P3-31 manage_schedule tool surface inherits the actionable error", () => {
  const { S } = require(path.join(ROOT, "src/runtime/sdk/tool-state.js"));
  const { manageSchedule } = require(path.join(ROOT, "src/runtime/sdk/tool-defs-platform.js"));

  it("cancel (SDK path) returns the rich reason, not a bare 'Task not found'", async () => {
    const agent = fakeAgent({ tasks: [{ id: "mvkkbxy0-5s98vecc" }] });
    const prev = S._routineAgent;
    // S exposes live getters bound to module state — patch setSpecialists instead
    const toolState = require(path.join(ROOT, "src/runtime/sdk/tool-state.js"));
    expect(typeof toolState.setSpecialists).toBe("function");
    toolState.setSpecialists({ routineAgent: agent });
    try {
      const out = await manageSchedule.execute({ action: "cancel", job_id: "mvog5gwb-7uh5j0fu" });
      expect(typeof out).toBe("string");
      expect(out).toMatch(/mvkkbxy0-5s98vecc/);
      expect(out).toMatch(/Do NOT retry this id/);
    } finally {
      toolState.setSpecialists({ routineAgent: prev });
    }
  });
});

// NOTE: `manage_schedule {action:"cancel_all"}` still counts every attempt as
// cancelled — tool-defs-platform.js lives inside the R21 pinned byte zone, so
// that honest-count needs its own pin rebase (logged as a separate backlog item).
// The cancel-by-id path, which is what actually burned fleet turns, is covered.
