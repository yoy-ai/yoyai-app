/**
 * AME Re-entry Protocol — Wave G4 tests
 *
 * Verifies the resume contract for a fresh, stateless session:
 *   - formatBrief(): compiles a ledger brief into prompt markdown
 *   - classifyGate(): human-gate decision (auto-continue vs escalate)
 *   - findActiveMission(): locates the single active mission
 *   - build() / buildActiveInjection(): end-to-end resume package
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { rmTmpDir } from "../helpers/tmp-dir.js";

const require = createRequire(import.meta.url);
const { MissionStore } = require("../../runtime/ame/mission-store.js");
const { ReentryProtocol, GATE } = require("../../runtime/ame/reentry-protocol.js");

let root;
let proto;

function mkMission(id, spec) {
  const dir = path.join(root, id);
  const ms = new MissionStore({ dir, id });
  ms.create(spec);
  return ms;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ame-reentry-"));
  proto = new ReentryProtocol({ missionsDir: root });
});

afterEach(() => {
  rmTmpDir(root);
});

describe("ReentryProtocol — construction", () => {
  it("requires missionsDir", () => {
    expect(() => new ReentryProtocol({})).toThrow(/missionsDir is required/);
  });
});

describe("ReentryProtocol — formatBrief", () => {
  it("returns empty string for null/empty brief", () => {
    expect(ReentryProtocol.formatBrief(null)).toBe("");
    expect(ReentryProtocol.formatBrief({})).toBe("");
  });

  it("compiles objective, progress, cursor, next and parked into markdown", () => {
    const ms = mkMission("m1", {
      objective: "Ship the AME",
      plan: [
        { id: "u1", title: "ledger" },
        { id: "u2", title: "cursor" },
        { id: "u3", title: "compiler" },
      ],
    });
    ms.startUnit("u1");
    ms.completeUnit("u1");
    ms.parkUnit("u2", "needs input");

    const brief = ms.buildReentryBrief();
    const txt = ReentryProtocol.formatBrief(brief);

    expect(txt).toContain("ACTIVE MISSION — m1");
    expect(txt).toContain("Ship the AME");
    expect(txt).toContain("1/3 done");
    expect(txt).toContain("Next runnable:** u3");
    expect(txt).toContain("Parked (revisit later):** u2");
    expect(txt).toMatch(/Resume from the cursor/);
  });
});

describe("ReentryProtocol — classifyGate (human-gate)", () => {
  it("keeps grinding (NONE) when a runnable unit exists", () => {
    const g = ReentryProtocol.classifyGate({
      next: { id: "u3", title: "x" },
      awaitingReview: [],
      parked: ["u2"],
      blocked: [],
    });
    expect(g.gate).toBe(GATE.NONE);
    expect(g.escalate).toBe(false);
  });

  it("escalates for review when nothing runnable and a unit awaits review", () => {
    const g = ReentryProtocol.classifyGate({
      next: null,
      awaitingReview: ["u4"],
      parked: [],
      blocked: [],
    });
    expect(g.gate).toBe(GATE.AWAITING_REVIEW);
    expect(g.escalate).toBe(true);
    expect(g.units).toEqual(["u4"]);
  });

  it("escalates for a FINAL SWEEP when nothing runnable but parked/blocked remain", () => {
    const g = ReentryProtocol.classifyGate({
      next: null,
      awaitingReview: [],
      parked: ["u2"],
      blocked: ["u5"],
    });
    expect(g.gate).toBe(GATE.FINAL_SWEEP);
    expect(g.escalate).toBe(true);
    expect(g.units).toEqual(["u5", "u2"]);
  });

  it("reports COMPLETE when nothing runnable and nothing outstanding", () => {
    const g = ReentryProtocol.classifyGate({
      next: null,
      awaitingReview: [],
      parked: [],
      blocked: [],
    });
    expect(g.gate).toBe(GATE.COMPLETE);
    expect(g.escalate).toBe(false);
  });
});

describe("ReentryProtocol — findActiveMission & build", () => {
  it("returns null when no missions exist", () => {
    expect(proto.findActiveMission()).toBeNull();
    const built = proto.buildActiveInjection();
    expect(built.missionId).toBeNull();
    expect(built.injection).toBe("");
  });

  it("locates the single active mission and builds a resume package", () => {
    mkMission("m1", { objective: "Mission One", plan: [{ id: "u1", title: "a" }] });
    const active = proto.findActiveMission();
    expect(active.id).toBe("m1");

    const built = proto.build("m1");
    expect(built.brief.objective).toBe("Mission One");
    expect(built.injection).toContain("Mission One");
    expect(built.gate.gate).toBe(GATE.NONE);
  });

  it("buildActiveInjection wires id + injection + gate together", () => {
    const ms = mkMission("m1", { objective: "Big Mission", plan: [{ id: "u1", title: "a" }] });
    ms.startUnit("u1");
    ms.completeUnit("u1");

    const built = proto.buildActiveInjection();
    expect(built.missionId).toBe("m1");
    expect(built.injection).toContain("Big Mission");
    // all units done, nothing outstanding → COMPLETE (no escalation)
    expect(built.gate.gate).toBe(GATE.COMPLETE);
  });

  it("build() on a missing mission returns a safe empty package", () => {
    const built = proto.build("nope");
    expect(built.brief).toBeNull();
    expect(built.injection).toBe("");
    expect(built.gate.escalate).toBe(false);
  });
});
