/**
 * AME Mission Planner — Wave G8a tests
 *
 * Verifies objective → plan DAG decomposition + the confirmation gate:
 *   - heuristicDecompose(): deterministic 5-phase spine, chained deps
 *   - validatePlan(): unique ids, valid deps, cycle + self-dep detection
 *   - plan(): uses injected decomposer; falls back on failure
 *   - materialise(): DRAFT until confirmed, ACTIVE when confirmed
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { MissionStore, MISSION_STATUS } = require("../../runtime/ame/mission-store.js");
const {
  MissionPlanner,
  validatePlan,
  heuristicDecompose,
  materialise,
} = require("../../runtime/ame/mission-planner.js");

let root;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ame-g8a-"));
});
afterEach(() => {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch (e) {
    // force:true already covers ENOENT, so reaching here means a real surprise
    // (EPERM/EBUSY) that would otherwise leave a /tmp sandbox behind silently.
    console.warn("[g8a-mission-planner] tmp cleanup failed:", e && e.code, root);
  }
});

describe("heuristicDecompose", () => {
  it("produces a 5-unit chained spine", () => {
    const units = heuristicDecompose("Translate 4 sites into 11 languages");
    expect(units.length).toBe(5);
    expect(units[0].dependsOn).toEqual([]);
    expect(units[1].dependsOn).toEqual([units[0].id]);
    for (const u of units) expect(u.title).toMatch(/Translate 4 sites/);
  });
});

describe("validatePlan", () => {
  it("accepts a valid plan", () => {
    const v = validatePlan([{ id: "a" }, { id: "b", dependsOn: ["a"] }]);
    expect(v.ok).toBe(true);
    expect(v.errors).toEqual([]);
  });
  it("rejects duplicate ids", () => {
    expect(validatePlan([{ id: "a" }, { id: "a" }]).ok).toBe(false);
  });
  it("rejects unknown + self deps", () => {
    expect(validatePlan([{ id: "a", dependsOn: ["ghost"] }]).ok).toBe(false);
    expect(validatePlan([{ id: "a", dependsOn: ["a"] }]).ok).toBe(false);
  });
  it("detects cycles", () => {
    const v = validatePlan([
      { id: "a", dependsOn: ["b"] },
      { id: "b", dependsOn: ["a"] },
    ]);
    expect(v.ok).toBe(false);
    expect(v.errors.join(" ")).toMatch(/cycle/i);
  });
  it("rejects empty plan", () => {
    expect(validatePlan([]).ok).toBe(false);
  });
});

describe("MissionPlanner.plan", () => {
  it("uses injected decomposer", async () => {
    const p = new MissionPlanner({ decompose: async () => [{ id: "x" }, { id: "y", dependsOn: ["x"] }] });
    const r = await p.plan("obj");
    expect(r.ok).toBe(true);
    expect(r.source).toBe("decomposer");
    expect(r.units.length).toBe(2);
    expect(r.status).toBe(MISSION_STATUS.DRAFT);
  });
  it("falls back to heuristic when decomposer throws", async () => {
    const p = new MissionPlanner({
      decompose: async () => {
        throw new Error("llm down");
      },
    });
    const r = await p.plan("obj");
    expect(r.ok).toBe(true);
    expect(r.source).toMatch(/fallback/);
    expect(r.units.length).toBe(5);
  });
  it("rejects missing objective", async () => {
    const p = new MissionPlanner();
    expect((await p.plan("")).ok).toBe(false);
  });
});

describe("materialise — confirmation gate", () => {
  it("creates DRAFT (cursored to nothing) when not confirmed", async () => {
    const dir = path.join(root, "m1");
    const store = new MissionStore({ dir, id: "m1" });
    const p = new MissionPlanner();
    const plan = await p.plan("big goal");
    const data = materialise(store, plan, false);
    expect(data.status).toBe(MISSION_STATUS.DRAFT);
    expect(data.cursor.unitId).toBeNull();
    // gate is enforced at the driver (only ACTIVE missions run), not by store primitives:
    expect(store.load().units.every((u) => u.status === "pending")).toBe(true);
  });
  it("creates ACTIVE and runnable when confirmed", async () => {
    const dir = path.join(root, "m2");
    const store = new MissionStore({ dir, id: "m2" });
    const p = new MissionPlanner();
    const plan = await p.plan("big goal");
    const data = materialise(store, plan, true);
    expect(data.status).toBe(MISSION_STATUS.ACTIVE);
    expect(store.nextRunnable()).not.toBeNull();
  });
});
