import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import os from "os";
import path from "path";

const require = createRequire(import.meta.url);
const { MissionScheduler, DECISION, stuckUnitIds, hasRunnableUnit } = require(
  path.resolve(process.cwd(), "src/runtime/ame/mission-scheduler.js"),
);
const { MissionStore, UNIT_STATUS, MISSION_STATUS } = require(
  path.resolve(process.cwd(), "src/runtime/ame/mission-store.js"),
);
const { GATE } = require(path.resolve(process.cwd(), "src/runtime/ame/continuation-host.js"));

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "g10-"));
});
afterEach(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (err) {
    // teardown failure must be visible: EPERM/EBUSY means the run left a handle open
    console.error(`g10 teardown: rmSync failed for ${dir}: ${err && err.message}`);
  }
});

describe("G10 stuckUnitIds (dependency-aware dead-end)", () => {
  it("flags a pending unit whose transitive dep is parked", () => {
    const data = {
      units: [
        { id: "u1", status: UNIT_STATUS.PARKED, dependsOn: [] },
        { id: "u2", status: UNIT_STATUS.PENDING, dependsOn: ["u1"] },
        { id: "u3", status: UNIT_STATUS.PENDING, dependsOn: ["u2"] },
        { id: "u4", status: UNIT_STATUS.PENDING, dependsOn: [] },
      ],
    };
    const stuck = stuckUnitIds(data);
    expect(stuck.sort()).toEqual(["u2", "u3"]);
  });

  it("treats BLOCKED as a terminal block too", () => {
    const data = {
      units: [
        { id: "a", status: UNIT_STATUS.BLOCKED, dependsOn: [] },
        { id: "b", status: UNIT_STATUS.PENDING, dependsOn: ["a"] },
      ],
    };
    expect(stuckUnitIds(data)).toEqual(["b"]);
  });

  it("returns empty when no pending unit is behind a block", () => {
    const data = {
      units: [
        { id: "a", status: UNIT_STATUS.DONE, dependsOn: [] },
        { id: "b", status: UNIT_STATUS.PENDING, dependsOn: ["a"] },
      ],
    };
    expect(stuckUnitIds(data)).toEqual([]);
  });
});

describe("G10 hasRunnableUnit", () => {
  it("true when a pending unit has all deps done", () => {
    const data = {
      units: [
        { id: "a", status: UNIT_STATUS.DONE, dependsOn: [] },
        { id: "b", status: UNIT_STATUS.PENDING, dependsOn: ["a"] },
      ],
    };
    expect(hasRunnableUnit(data)).toBe(true);
  });

  it("false when the only pending unit waits on a parked dep", () => {
    const data = {
      units: [
        { id: "a", status: UNIT_STATUS.PARKED, dependsOn: [] },
        { id: "b", status: UNIT_STATUS.PENDING, dependsOn: ["a"] },
      ],
    };
    expect(hasRunnableUnit(data)).toBe(false);
  });
});

describe("G10 decide() — stop vs continue", () => {
  const S = (opts = {}) => new MissionScheduler({ dir, run: () => {}, sleep: async () => {}, ...opts });

  it("stops when mission missing / not active", () => {
    const s = S();
    expect(s.decide({ result: "no-mission" }).decision).toBe(DECISION.STOP_NOT_ACTIVE);
    expect(s.decide({ result: "not-active", gate: { gate: GATE.NOT_ACTIVE } }).decision).toBe(DECISION.STOP_NOT_ACTIVE);
  });

  it("stops when locked", () => {
    const s = S();
    expect(s.decide({ gate: { gate: GATE.LOCKED } }).decision).toBe(DECISION.STOP_LOCKED);
  });

  it("stops on abort", () => {
    const s = S();
    expect(s.decide({ result: "aborted" }).decision).toBe(DECISION.STOP_ABORTED);
  });

  it("stops COMPLETE when all done", () => {
    const s = S();
    expect(s.decide({ gate: { gate: GATE.COMPLETE } }).decision).toBe(DECISION.STOP_COMPLETE);
  });

  it("stops REVIEW when results await human review", () => {
    const s = S();
    expect(s.decide({ gate: { gate: GATE.AWAITING_REVIEW } }).decision).toBe(DECISION.STOP_REVIEW);
  });

  it("CONTINUE when gate NONE (runnable remains)", () => {
    const s = S();
    expect(s.decide({ gate: { gate: GATE.NONE } }).decision).toBe(DECISION.CONTINUE);
  });

  it("STOP_DEADEND when all remaining pending units are behind a parked dep", () => {
    const s = S();
    const data = {
      units: [
        { id: "u1", status: UNIT_STATUS.PARKED, dependsOn: [] },
        { id: "u2", status: UNIT_STATUS.PENDING, dependsOn: ["u1"] },
      ],
    };
    const d = s.decide({ gate: { gate: GATE.FINAL_SWEEP } }, data);
    expect(d.decision).toBe(DECISION.STOP_DEADEND);
  });

  it("CONTINUE from FINAL_SWEEP if some pending unit is still runnable", () => {
    const s = S();
    const data = {
      units: [
        { id: "u1", status: UNIT_STATUS.DONE, dependsOn: [] },
        { id: "u2", status: UNIT_STATUS.PENDING, dependsOn: ["u1"] },
        { id: "u9", status: UNIT_STATUS.PARKED, dependsOn: [] },
      ],
    };
    expect(s.decide({ gate: { gate: GATE.FINAL_SWEEP } }, data).decision).toBe(DECISION.CONTINUE);
  });
});

describe("G10 run() — completion-triggered chain", () => {
  it("fires session after session until COMPLETE, then stops", async () => {
    const seen = [];
    let n = 0;
    const s = new MissionScheduler({
      dir,
      run: () => {},
      sleep: async () => {},
      runSession: async () => {
        n += 1;
        seen.push(n);
        // pretend each session completes 1 unit; finish after 3
        if (n >= 3) return { ran: true, result: "completed", unitsRun: 1, gate: { gate: GATE.COMPLETE } };
        return { ran: true, result: "awaiting-review", unitsRun: 1, gate: { gate: GATE.NONE } };
      },
    });
    const out = await s.run();
    expect(seen).toEqual([1, 2, 3]);
    expect(out.sessions).toBe(3);
    expect(out.stopped.decision).toBe(DECISION.STOP_COMPLETE);
  });

  it("never fires the next session before the previous resolves (sequential)", async () => {
    const order = [];
    let sessionNo = 0;
    let concurrent = 0;
    let maxConcurrent = 0;
    const s = new MissionScheduler({
      dir,
      run: () => {},
      sleep: async () => {},
      runSession: async () => {
        sessionNo += 1;
        const id = sessionNo;
        concurrent += 1;
        maxConcurrent = Math.max(maxConcurrent, concurrent);
        order.push(`start${id}`);
        await new Promise((r) => setTimeout(r, 10));
        order.push(`end${id}`);
        concurrent -= 1;
        if (id >= 2) {
          return { ran: true, result: "completed", unitsRun: 1, gate: { gate: GATE.COMPLETE } };
        }
        return { ran: true, result: "awaiting-review", unitsRun: 1, gate: { gate: GATE.NONE } };
      },
    });
    await s.run();
    // strict interleave: start1, end1, start2, end2 — no overlap ever
    expect(order).toEqual(["start1", "end1", "start2", "end2"]);
    expect(maxConcurrent).toBe(1);
  });

  it("applies the idle delay only BETWEEN sessions (not before the first)", async () => {
    const delays = [];
    let calls = 0;
    const s = new MissionScheduler({
      dir,
      run: () => {},
      idleMs: 5000,
      sleep: async (ms) => {
        delays.push(ms);
      },
      runSession: async () => {
        calls += 1;
        if (calls >= 3) return { ran: true, result: "completed", unitsRun: 1, gate: { gate: GATE.COMPLETE } };
        return { ran: true, result: "awaiting-review", unitsRun: 1, gate: { gate: GATE.NONE } };
      },
    });
    await s.run();
    // 3 sessions → 2 inter-session delays (not before #1, not after the last)
    expect(delays).toEqual([5000, 5000]);
  });

  it("stops immediately on LOCKED (no double-drive)", async () => {
    let calls = 0;
    const s = new MissionScheduler({
      dir,
      run: () => {},
      sleep: async () => {},
      runSession: async () => {
        calls += 1;
        return { ran: false, result: "locked", gate: { gate: GATE.LOCKED } };
      },
    });
    const out = await s.run();
    expect(calls).toBe(1);
    expect(out.stopped.decision).toBe(DECISION.STOP_LOCKED);
  });

  it("runaway guard: stops at maxSessions", async () => {
    let calls = 0;
    const s = new MissionScheduler({
      dir,
      run: () => {},
      sleep: async () => {},
      maxSessions: 4,
      runSession: async () => {
        calls += 1;
        return { ran: true, result: "awaiting-review", unitsRun: 1, gate: { gate: GATE.NONE } };
      },
    });
    const out = await s.run();
    expect(calls).toBe(4);
    expect(out.stopped.decision).toBe(DECISION.STOP_BUDGET);
  });

  it("captures a thrown session as STOP_ERROR without crashing", async () => {
    const s = new MissionScheduler({
      dir,
      run: () => {},
      sleep: async () => {},
      runSession: async () => {
        throw new Error("boom");
      },
    });
    const out = await s.run();
    expect(out.stopped.decision).toBe(DECISION.STOP_ERROR);
    expect(out.stopped.reason).toContain("boom");
  });
});
