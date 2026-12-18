/**
 * AME Facade — Wave G9 tests
 *
 * Verifies the single import surface + createAME factory + one end-to-end
 * objective→plan→materialise→run flow driven purely through the facade.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { rmTmpDir } from "../helpers/tmp-dir.js";

const require = createRequire(import.meta.url);
const ame = require("../../runtime/ame/index.js");

let root;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ame-g9-"));
});
afterEach(() => {
  rmTmpDir(root);
});

describe("AME facade — exports", () => {
  it("exposes the whole engine", () => {
    for (const k of [
      "createAME",
      "MissionStore",
      "ContinuationDriver",
      "UnitExecutor",
      "MissionPlanner",
      "WorkingSetCompiler",
      "ContextWindowRegistry",
      "runMission",
      "SessionBoundary",
      "validatePlan",
      "heuristicDecompose",
      "materialise",
    ]) {
      expect(ame[k], `missing ${k}`).toBeTruthy();
    }
  });

  it("UNIT_STATUS + MISSION_STATUS + DRIVE_RESULT + OUTCOME present", () => {
    expect(ame.UNIT_STATUS.PENDING).toBe("pending");
    expect(ame.MISSION_STATUS.ACTIVE).toBe("active");
    expect(Object.keys(ame.DRIVE_RESULT).length).toBeGreaterThan(0);
    expect(Object.keys(ame.OUTCOME).length).toBeGreaterThan(0);
  });
});

describe("createAME factory", () => {
  it("returns a usable instance", () => {
    const inst = ame.createAME({});
    expect(typeof inst.planObjective).toBe("function");
    expect(typeof inst.runMission).toBe("function");
    expect(typeof inst.openMission).toBe("function");
    expect(inst.planner).toBeTruthy();
  });
});

describe("AME facade — end to end", () => {
  it("plans → confirms → runs to completion", async () => {
    // plan
    const planner = new ame.MissionPlanner({
      decompose: async (o) => [
        { id: "a", title: o },
        { id: "b", dependsOn: ["a"] },
      ],
    });
    const plan = await planner.plan("ship the thing");
    expect(plan.ok).toBe(true);

    // materialise (confirmed)
    const dir = path.join(root, "m1");
    const store = new ame.MissionStore({ dir, id: "m1" });
    const data = ame.materialise(store, plan, true);
    expect(data.status).toBe("active");

    // run
    const res = await ame.runMission({ dir, run: async () => ({ status: "done", result: "ok" }) });
    expect(res.ran).toBe(true);
    expect(res.unitsRun).toBe(2);
    store.load(); // re-read durable ledger (runMission used its own instance)
    expect(store.buildReentryBrief().progress.done).toBe(2);
  });

  it("heuristic plan supports a real objective end-to-end", async () => {
    const plan = await new ame.MissionPlanner().plan("Translate 4 websites into 11 languages");
    expect(plan.units.length).toBe(5);
    expect(ame.validatePlan(plan.units).ok).toBe(true);
  });
});
