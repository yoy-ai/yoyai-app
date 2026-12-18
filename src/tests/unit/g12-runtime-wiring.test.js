/**
 * AME Wave G12 — live runtime wiring integration
 *
 * Proves the G11 bridge is actually CONNECTED in the live runtime path
 * (not merely an island library). Exercises the real RoutineAgent singleton:
 *   - init() attaches a MissionHost to its live TaskScheduler
 *   - setExecutionFn() wraps the executor mission-aware
 *   - a `kind:"mission"` task fires the autonomous chain (NOT the one-shot path)
 *   - a normal task keeps using the original executor untouched
 *   - setMissionRunner() supplies the per-unit worker
 *   - resumeMissions() is a no-op when nothing is ACTIVE
 */
import { describe, it, expect, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { routineAgent } = require("../../runtime/routine-agent");
const { MissionStore } = require("../../runtime/ame/mission-store.js");
const { materialise } = require("../../runtime/ame/mission-planner.js");
const { DECISION } = require("../../runtime/ame/mission-scheduler.js");

const roots = [];
function tmp() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "ame-g12-"));
  roots.push(d);
  return d;
}
afterEach(() => {
  for (const r of roots.splice(0)) {
    try {
      fs.rmSync(r, { recursive: true, force: true });
    } catch (err) {
      // Teardown must never fail the run, but a leaked tmp tree has to be visible.
      const line = `[g12-tmp] teardown failed for ${r}: ${(err && err.message) || err}`;
      console.error(line.length > 200 ? line.slice(0, 200) + "\u2026" : line);
    }
  }
});

describe("G12 — live runtime wiring (routine-agent + AME)", () => {
  it("attaches a MissionHost to the live scheduler on init", () => {
    const dir = tmp();
    routineAgent.init({ dataDir: dir, ipcSend: () => {}, executionFn: async () => ({ ok: true }) });
    expect(routineAgent._missionHost).toBeTruthy();
    expect(routineAgent._scheduler.missionHost).toBe(routineAgent._missionHost);
  });

  it("routes mission tasks to the chain while normal tasks keep the raw path", async () => {
    const dir = tmp();
    const normal = [];
    routineAgent.init({
      dataDir: dir,
      ipcSend: () => {},
      executionFn: async (t) => {
        normal.push(t.message);
        return { ok: true };
      },
    });

    // Build a real ACTIVE mission on disk at <workspace>/missions/<id>
    const missionsDir = routineAgent._missionHost.missionsDir;
    fs.mkdirSync(missionsDir, { recursive: true });
    const mdir = path.join(missionsDir, "m1");
    const store = new MissionStore({ dir: mdir, id: "m1" });
    materialise(store, { ok: true, objective: "obj", units: [{ id: "u1" }, { id: "u2" }], source: "g12" }, true);

    // Supply the unit worker (as relay._runMissionUnit does)
    const ran = [];
    routineAgent.setMissionRunner(async (unit) => {
      ran.push(unit.id);
      return { status: "done", result: "ok" };
    });

    const fn = routineAgent._scheduler._executionFn;
    expect(typeof fn).toBe("function");

    // 1) normal task → original one-shot path, untouched
    await fn({ type: "one-shot", id: "t1", message: "remind me" });
    expect(normal).toEqual(["remind me"]);

    // 2) mission task → autonomous chain
    const m = await fn({ kind: "mission", missionId: "m1" });
    expect(m.chained).toBe(true);
    await m.promise;
    expect(ran).toEqual(["u1", "u2"]);
    expect(routineAgent._missionHost.lastResult("m1").decision).toBe(DECISION.STOP_COMPLETE);
  });

  it("resumeMissions() is a no-op when nothing is ACTIVE", () => {
    const dir = tmp();
    routineAgent.init({ dataDir: dir, ipcSend: () => {}, executionFn: async () => ({}) });
    expect(routineAgent.resumeMissions()).toEqual([]);
  });
});
