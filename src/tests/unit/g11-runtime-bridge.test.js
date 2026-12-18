import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import os from "os";
import path from "path";

const require = createRequire(import.meta.url);
const RB = require(path.resolve(process.cwd(), "src/runtime/ame/runtime-bridge.js"));
const {
  isMissionTask,
  MissionHost,
  createMissionAwareExecutionFn,
  installMissionSupport,
  resumeActiveMissions,
  MISSION_KIND,
} = RB;
const { MissionStore, MISSION_STATUS } = require(path.resolve(process.cwd(), "src/runtime/ame/mission-store.js"));
const { DECISION } = require(path.resolve(process.cwd(), "src/runtime/ame/mission-scheduler.js"));
const { GATE } = require(path.resolve(process.cwd(), "src/runtime/ame/continuation-host.js"));

let root;
let missionsDir;
let dir;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "g11-"));
  missionsDir = path.join(root, "missions");
  fs.mkdirSync(missionsDir, { recursive: true });
  dir = path.join(missionsDir, "m1");
});
afterEach(() => {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch (err) {
    // teardown failure must be visible, not swallowed — bounded so a huge path cannot flood CI
    console.warn("[g11-runtime-bridge] tmp teardown failed:", String(err && err.message).slice(0, 200));
  }
});

const fakeScheduler = () => {
  const events = [];
  const notes = [];
  return {
    _notify: (m) => notes.push(m),
    emit: (n, p) => events.push({ n, p }),
    events,
    notes,
  };
};

function sessionReturning(gates) {
  let i = 0;
  return async () => {
    const g = gates[Math.min(i, gates.length - 1)];
    i += 1;
    return { ran: true, result: "ok", unitsRun: 1, gate: { gate: g } };
  };
}

describe("G11 isMissionTask", () => {
  it("true for kind=mission", () => {
    expect(isMissionTask({ kind: MISSION_KIND, missionId: "m1" })).toBe(true);
  });
  it("true for a missionId-bearing task", () => {
    expect(isMissionTask({ missionId: "m1", message: "x" })).toBe(true);
  });
  it("false for normal tasks / null", () => {
    expect(isMissionTask({ type: "one-shot", message: "hi" })).toBe(false);
    expect(isMissionTask(null)).toBe(false);
    expect(isMissionTask(undefined)).toBe(false);
  });
});

describe("G11 MissionHost.run — completion-triggered chain", () => {
  it("runs one session and stops on COMPLETE, notifying the human", async () => {
    const sch = fakeScheduler();
    const host = new MissionHost({
      scheduler: sch,
      missionsDir,
      notify: (m) => sch.notes.push(m),
      runSession: sessionReturning([GATE.COMPLETE]),
    });
    const out = await host.run({ missionId: "m1", dir, run: () => {} });
    expect(out.sessions).toBe(1);
    expect(out.decision).toBe(DECISION.STOP_COMPLETE);
    expect(sch.notes.some((m) => m.includes("已完成"))).toBe(true);
  });

  it("chains sessions until COMPLETE (never mid-work)", async () => {
    const seen = [];
    let n = 0;
    const sch = fakeScheduler();
    const host = new MissionHost({
      scheduler: sch,
      missionsDir,
      runSession: async () => {
        n += 1;
        seen.push(n);
        if (n >= 3) return { ran: true, result: "ok", unitsRun: 1, gate: { gate: GATE.COMPLETE } };
        return { ran: true, result: "ok", unitsRun: 1, gate: { gate: GATE.NONE } };
      },
      idleMs: 0,
    });
    const out = await host.run({ missionId: "m1", dir, run: () => {} });
    expect(seen).toEqual([1, 2, 3]);
    expect(out.decision).toBe(DECISION.STOP_COMPLETE);
  });

  it("is idempotent per missionId — a second call returns the SAME promise (no double-drive)", async () => {
    const sch = fakeScheduler();
    let starts = 0;
    const host = new MissionHost({
      scheduler: sch,
      missionsDir,
      idleMs: 0,
      runSession: async () => {
        starts += 1;
        await new Promise((r) => setTimeout(r, 15));
        if (starts >= 2) return { ran: true, result: "ok", unitsRun: 1, gate: { gate: GATE.COMPLETE } };
        return { ran: true, result: "ok", unitsRun: 1, gate: { gate: GATE.NONE } };
      },
    });
    const p1 = host.run({ missionId: "m1", dir, run: () => {} });
    const p2 = host.run({ missionId: "m1", dir, run: () => {} });
    expect(p1).toBe(p2);
    expect(host.isRunning("m1")).toBe(true);
    const out = await p1;
    expect(out.decision).toBe(DECISION.STOP_COMPLETE);
    expect(host.isRunning("m1")).toBe(false);
  });

  it("notifies on dead-end (all remaining blocked behind parked)", async () => {
    const sch = fakeScheduler();
    // seed on-disk ledger with a parked unit blocking a pending one
    const store = new MissionStore({ dir, id: "m1" });
    store.create({
      objective: "x",
      plan: [
        { id: "u1", title: "u1" },
        { id: "u2", title: "u2", dependsOn: ["u1"] },
      ],
    });
    store.parkUnit("u1", "needs human");
    const host = new MissionHost({
      scheduler: sch,
      missionsDir,
      notify: (m) => sch.notes.push(m),
      idleMs: 0,
      runSession: async () => ({ ran: true, result: "ok", unitsRun: 0, gate: { gate: GATE.FINAL_SWEEP } }),
    });
    const out = await host.run({ missionId: "m1", dir, run: () => {} });
    expect(out.decision).toBe(DECISION.STOP_DEADEND);
    expect(sch.notes.some((m) => m.includes("卡死"))).toBe(true);
  });

  it("stops on LOCKED silently (no user noise)", async () => {
    const sch = fakeScheduler();
    const host = new MissionHost({
      scheduler: sch,
      missionsDir,
      notify: (m) => sch.notes.push(m),
      idleMs: 0,
      runSession: async () => ({ ran: false, result: "locked", gate: { gate: GATE.LOCKED } }),
    });
    const out = await host.run({ missionId: "m1", dir, run: () => {} });
    expect(out.decision).toBe(DECISION.STOP_LOCKED);
    expect(sch.notes.length).toBe(0);
  });

  it("emits mission-event on the scheduler (observability)", async () => {
    const sch = fakeScheduler();
    const host = new MissionHost({
      scheduler: sch,
      missionsDir,
      idleMs: 0,
      runSession: sessionReturning([GATE.COMPLETE]),
    });
    await host.run({ missionId: "m1", dir, run: () => {} });
    expect(sch.events.some((e) => e.n === "mission-event")).toBe(true);
  });

  it("surfaces a chain error as STOP_ERROR + notify", async () => {
    const sch = fakeScheduler();
    const host = new MissionHost({
      scheduler: sch,
      missionsDir,
      notify: (m) => sch.notes.push(m),
      idleMs: 0,
      runSession: async () => {
        throw new Error("boom");
      },
    });
    const out = await host.run({ missionId: "m1", dir, run: () => {} });
    expect(out.decision).toBe(DECISION.STOP_ERROR);
    expect(sch.notes.some((m) => m.includes("出錯"))).toBe(true);
  });
});

describe("G11 createMissionAwareExecutionFn", () => {
  it("routes mission tasks to the host, others to the original fn", async () => {
    const sch = fakeScheduler();
    const host = new MissionHost({
      scheduler: sch,
      missionsDir,
      idleMs: 0,
      runSession: sessionReturning([GATE.COMPLETE]),
    });
    const calls = [];
    const fn = createMissionAwareExecutionFn({
      original: async (t) => {
        calls.push(t.message);
        return { success: true, routed: "original" };
      },
      host,
    });
    const normal = await fn({ type: "one-shot", message: "remind me" });
    expect(normal.routed).toBe("original");
    expect(calls).toEqual(["remind me"]);

    const mission = await fn({ kind: MISSION_KIND, missionId: "m1", dir });
    expect(mission.chained).toBe(true);
    expect(mission.mission).toBe("m1");
    await mission.promise; // settle the chain
  });
});

describe("G11 resumeActiveMissions (boot resume)", () => {
  it("kicks ACTIVE missions and skips non-existent / empty dirs", async () => {
    const sch = fakeScheduler();
    const host = new MissionHost({
      scheduler: sch,
      missionsDir,
      getRun: () => () => {},
      idleMs: 0,
      runSession: sessionReturning([GATE.COMPLETE]),
    });
    // m1 ACTIVE
    new MissionStore({ dir, id: "m1" }).create({ objective: "x", plan: [{ id: "u1", title: "u1" }] });
    // m2 parked/not active (delete ledger status → simulate non-active by removing file)
    const dir2 = path.join(missionsDir, "m2");
    new MissionStore({ dir: dir2, id: "m2" }).create({ objective: "y", plan: [{ id: "u1", title: "u1" }] });
    const d2 = JSON.parse(fs.readFileSync(path.join(dir2, "mission.json"), "utf8"));
    d2.status = MISSION_STATUS.DRAFT;
    fs.writeFileSync(path.join(dir2, "mission.json"), JSON.stringify(d2, null, 2));

    const kicked = resumeActiveMissions(host, { missionsDir });
    const ids = kicked.map((k) => k.missionId);
    expect(ids).toContain("m1");
    expect(ids).not.toContain("m2");
    await Promise.all(kicked.map((k) => k.promise));
    expect(host.lastResult("m1").decision).toBe(DECISION.STOP_COMPLETE);
  });

  it("returns [] when missionsDir does not exist", () => {
    const host = new MissionHost({ missionsDir: path.join(root, "nope") });
    expect(resumeActiveMissions(host)).toEqual([]);
  });
});

describe("G11 installMissionSupport", () => {
  it("attaches a MissionHost to the scheduler", () => {
    const sch = fakeScheduler();
    const host = installMissionSupport(sch, { missionsDir, idleMs: 0 });
    expect(sch.missionHost).toBe(host);
    expect(host instanceof MissionHost).toBe(true);
  });
  it("throws without a scheduler", () => {
    expect(() => installMissionSupport(null)).toThrow();
  });
});
