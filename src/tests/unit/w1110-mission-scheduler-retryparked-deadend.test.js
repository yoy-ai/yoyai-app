import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import os from "os";
import path from "path";

const require = createRequire(import.meta.url);
const { MissionScheduler, DECISION, stuckUnitIds } = require(
  path.resolve(process.cwd(), "src/runtime/ame/mission-scheduler.js"),
);
const { MissionStore, UNIT_STATUS } = require(path.resolve(process.cwd(), "src/runtime/ame/mission-store.js"));
const { GATE } = require(path.resolve(process.cwd(), "src/runtime/ame/continuation-host.js"));

let dir;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "w1110-a35-"));
});
afterEach(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    console.error("[w1110-a35] afterEach rm failed:", String((e && e.message) || e).slice(0, 200));
  }
});

const parkedDepData = () => ({
  units: [
    { id: "A", status: UNIT_STATUS.PARKED, dependsOn: [] },
    { id: "B", status: UNIT_STATUS.PENDING, dependsOn: ["A"] },
  ],
});

// Single owner for the decide()-only scheduler literal (dir is never used by
// decide(); it exists so the constructor has a value).
const mkScheduler = (opts = {}) =>
  new MissionScheduler({ dir: "/tmp/x", run: () => {}, sleep: async () => {}, ...opts });

function mkMission(root, { park = true } = {}) {
  const d = path.join(root, "m1");
  const store = new MissionStore({ dir: d });
  store.create({
    objective: "A35 retryParked contract",
    plan: [
      { id: "A", title: "A", dependsOn: [] },
      { id: "B", title: "B", dependsOn: ["A"] },
    ],
  });
  if (park) store.parkUnit("A", "flaky network");
  return d;
}

// A35-7 and A35-8 were the same 18/19-line fixture with one option differing:
// a run() whose every session returns budget/FINAL_SWEEP. Single owner.
async function runBounded(opts = {}) {
  let sessions = 0;
  const s = new MissionScheduler({
    dir: mkMission(dir),
    run: () => {},
    idleMs: 0,
    sleep: async () => {},
    ...opts,
    runSession: async () => {
      sessions += 1;
      return { result: "budget", gate: { gate: GATE.FINAL_SWEEP } };
    },
  });
  const out = await s.run();
  return { sessions, out };
}

describe("W1110-A35 — retryParked must not be short-circuited by dead-end detection", () => {
  it("A35-1: default (retryParked off) still reports the parked-dep unit as stuck", () => {
    expect(stuckUnitIds(parkedDepData())).toEqual(["B"]);
  });

  it("A35-2: retryParked=true treats parked/blocked as retryable, not terminal", () => {
    expect(stuckUnitIds(parkedDepData(), { retryParked: true })).toEqual([]);
  });

  it("A35-3: decide() stops dead-end on FINAL_SWEEP when retryParked is OFF", () => {
    const s = mkScheduler();
    const out = s.decide({ result: "budget", gate: { gate: GATE.FINAL_SWEEP } }, parkedDepData());
    expect(out.decision).toBe(DECISION.STOP_DEADEND);
  });

  it("A35-4: decide() CONTINUES on FINAL_SWEEP when retryParked is ON", () => {
    const s = mkScheduler({ retryParked: true });
    const out = s.decide({ result: "budget", gate: { gate: GATE.FINAL_SWEEP } }, parkedDepData());
    expect(out.decision).toBe(DECISION.CONTINUE);
    expect(out.reason).toContain("retryParked");
  });

  it("A35-5: decide() CONTINUES on gate NONE when retryParked is ON", () => {
    const s = mkScheduler({ retryParked: true });
    const out = s.decide({ result: "budget", gate: { gate: GATE.NONE } }, parkedDepData());
    expect(out.decision).toBe(DECISION.CONTINUE);
  });

  it("A35-6: run() gives the retry session a chance (2nd session requeues the parked dep)", async () => {
    const missionDir = mkMission(dir);
    let sessions = 0;
    const s = new MissionScheduler({
      dir: missionDir,
      run: () => {},
      retryParked: true,
      idleMs: 0,
      sleep: async () => {},
      runSession: async (ctx) => {
        sessions += 1;
        const st = new MissionStore({ dir: ctx.dir });
        if (sessions === 1) {
          // Dead-end-looking state, but retryParked says we will retry.
          return { result: "budget", gate: { gate: GATE.FINAL_SWEEP } };
        }
        // What ContinuationDriver.doDrive() actually does at session start.
        st.requeueParked();
        st.completeUnit("A", "recovered");
        st.completeUnit("B", "recovered");
        return { result: "complete", gate: { gate: GATE.COMPLETE } };
      },
    });
    const out = await s.run();
    expect(sessions).toBe(2);
    expect(out.stopped.decision).toBe(DECISION.STOP_COMPLETE);
  });

  it("A35-7: run() with retryParked OFF stops after one session (no behaviour change)", async () => {
    const { sessions, out } = await runBounded({ retryParked: false });
    expect(sessions).toBe(1);
    expect(out.stopped.decision).toBe(DECISION.STOP_DEADEND);
  });

  it("A35-8: retry loops stay bounded by maxSessions (runaway guard intact)", async () => {
    const { sessions, out } = await runBounded({ retryParked: true, maxSessions: 3 });
    expect(sessions).toBe(3);
    expect(out.stopped.decision).toBe(DECISION.STOP_BUDGET);
  });
});
