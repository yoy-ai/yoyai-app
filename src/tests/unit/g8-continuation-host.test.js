/**
 * AME Continuation Host — Wave G8 tests
 *
 * Verifies the runtime composition root:
 *   - only ACTIVE missions run (DRAFT is gated)
 *   - a full run completes and reports the COMPLETE gate
 *   - failures park-and-continue (mission never stalls) → FINAL_SWEEP gate
 *   - boundary writes a handoff note when context threshold is crossed
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { rmTmpDir } from "../helpers/tmp-dir.js";

const require = createRequire(import.meta.url);
const { MissionStore, MISSION_STATUS } = require("../../runtime/ame/mission-store.js");
const { runMission, classifyGate, GATE } = require("../../runtime/ame/continuation-host.js");
const { DRIVE_RESULT } = require("../../runtime/ame/continuation-driver.js");
const { materialise } = require("../../runtime/ame/mission-planner.js");

let root;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ame-g8-"));
});
afterEach(() => {
  rmTmpDir(root);
});

function mkActive(id, plan) {
  const dir = path.join(root, id);
  const store = new MissionStore({ dir, id });
  materialise(store, { ok: true, objective: "obj", units: plan, source: "test" }, true);
  return dir;
}

describe("classifyGate", () => {
  it("NONE when work remains", () => {
    expect(classifyGate({ next: { id: "u1" }, parked: [], blocked: [], awaitingReview: [] }).gate).toBe(GATE.NONE);
  });
  it("AWAITING_REVIEW when only review remains", () => {
    expect(classifyGate({ next: null, awaitingReview: ["u1"], parked: [], blocked: [] }).gate).toBe(
      GATE.AWAITING_REVIEW,
    );
  });
  it("FINAL_SWEEP when only parked/blocked remain", () => {
    expect(classifyGate({ next: null, awaitingReview: [], parked: ["u1"], blocked: [] }).gate).toBe(GATE.FINAL_SWEEP);
  });
  it("COMPLETE when nothing remains", () => {
    expect(classifyGate({ next: null, awaitingReview: [], parked: [], blocked: [] }).gate).toBe(GATE.COMPLETE);
  });
});

describe("runMission", () => {
  it("does not run a DRAFT mission", async () => {
    const dir = path.join(root, "draft");
    const store = new MissionStore({ dir, id: "draft" });
    materialise(store, { ok: true, objective: "obj", units: [{ id: "u1" }], source: "t" }, false);
    const r = await runMission({ dir, run: async () => ({ status: "done" }) });
    expect(r.ran).toBe(false);
    expect(r.result).toBe("not-active");
  });

  it("runs an ACTIVE mission to completion", async () => {
    const dir = mkActive("m1", [{ id: "u1" }, { id: "u2" }, { id: "u3" }]);
    const r = await runMission({ dir, run: async () => ({ status: "done", result: "ok" }) });
    expect(r.ran).toBe(true);
    expect(r.unitsRun).toBe(3);
    expect(r.result).toBe(DRIVE_RESULT.COMPLETED);
    expect(r.gate.gate).toBe(GATE.COMPLETE);
  });

  it("parks failures and continues, then escalates (FINAL_SWEEP)", async () => {
    const dir = mkActive("m2", [{ id: "u1" }, { id: "u2" }]);
    const r = await runMission({
      dir,
      run: async (unit) => (unit.id === "u1" ? { status: "done" } : { status: "failed", reason: "nope" }),
    });
    expect(r.ran).toBe(true);
    // u1 done, u2 parked → nothing advanceable → FINAL_SWEEP
    expect(r.gate.gate).toBe(GATE.FINAL_SWEEP);
    expect(r.gate.units).toContain("u2");
  });

  it("writes handoff when context threshold crossed", async () => {
    const dir = mkActive("m3", [{ id: "u1" }]);
    const r = await runMission({ dir, run: async () => ({ status: "done" }), usedTokens: 900, windowTokens: 1000 });
    expect(r.boundary.shouldHandoff).toBe(true);
    expect(r.handoffPath).toBeTruthy();
  });

  it("requires dir + run", async () => {
    await expect(runMission({})).rejects.toThrow();
    await expect(runMission({ dir: "/tmp/x" })).rejects.toThrow();
  });
});
