/**
 * [W1110] Session Boundary — "unmeasured is not the same as within budget"
 *
 * The G7 contract (session-boundary.js header) promises the boundary cuts a
 * session at 65 / 75 / 85% of the REAL context window. The only production
 * caller — MissionScheduler → continuation-host.runMission — passes NEITHER
 * usedTokens NOR windowTokens, so `usage` was structurally always 0 and the
 * module reported "within budget" forever: no checkpoint, no handoff note,
 * and the session dies on overflow instead of handing off with zero loss.
 *
 * These pins lock the fail-closed reading: an unknown window with tokens in
 * play must hand off (overflow is fatal, a handoff is cheap), and an
 * unmeasured session must never claim it is "within budget".
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { rmTmpDir } from "../helpers/tmp-dir.js";

const require = createRequire(import.meta.url);
const S = require("../../runtime/ame/session-boundary.js");
const { MissionStore } = require("../../runtime/ame/mission-store.js");
const { runMission } = require("../../runtime/ame/continuation-host.js");
const { materialise } = require("../../runtime/ame/mission-planner.js");

let root;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ame-w1110-cb-"));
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

describe("P1 — unknown window with tokens in play fails CLOSED", () => {
  it("hands off instead of claiming room it cannot compute", () => {
    const d = S.shouldHandoff({ usedTokens: 200000, windowTokens: 0 });
    expect(d.shouldHandoff).toBe(true);
    expect(d.level).toBe("warn");
    expect(d.usageKnown).toBe(false);
    expect(d.reason).toMatch(/fail-closed/);
  });
});

describe("P2 — unmeasured session never claims 'within budget'", () => {
  it("no figures at all → ok, but budget UNVERIFIED", () => {
    const d = S.shouldHandoff({});
    expect(d.shouldHandoff).toBe(false);
    expect(d.usageKnown).toBe(false);
    expect(d.reason).not.toMatch(/within budget/i);
    expect(d.reason).toMatch(/UNVERIFIED|not measured/i);
  });

  it("window known but used unmeasured → still not 'within budget'", () => {
    const d = S.shouldHandoff({ windowTokens: 1000000 });
    expect(d.shouldHandoff).toBe(false);
    expect(d.usageKnown).toBe(false);
    expect(d.reason).not.toMatch(/within budget/i);
  });
});

describe("P3 — live wiring: MissionScheduler-shaped call resolves the real window", () => {
  it("window comes from the registry (modelId), usage stays honestly unmeasured", async () => {
    const dir = mkActive("m1", [{ id: "u1" }]);
    // Exactly the args MissionScheduler._runSession passes: no token figures.
    const r = await runMission({ dir, run: async () => ({ status: "done" }), modelId: "glm-5.3" });
    expect(r.contextWindow.window).toBe(1000000);
    expect(String(r.contextWindow.source)).toMatch(/glm-5\.3/);
    expect(r.boundary.usageKnown).toBe(false);
    expect(r.boundary.reason).not.toMatch(/within budget/i);
  });

  it("with real usage + resolved window the 85% cut actually fires and writes handoff.json", async () => {
    const dir = mkActive("m2", [{ id: "u1" }, { id: "u2" }]);
    const r = await runMission({
      dir,
      run: async () => ({ status: "done" }),
      modelId: "glm-5.3",
      usedTokens: 900000, // 900k / 1M = 90% → hard
    });
    expect(r.boundary.usageKnown).toBe(true);
    expect(r.boundary.level).toBe("hard");
    expect(fs.existsSync(path.join(dir, "handoff.json"))).toBe(true);
    expect(r.handoffPath).toBeTruthy();
  });
});

describe("P4 — session wall-clock budget is resolved, not undefined", () => {
  it("defaults to the driver's own 30-minute budget and is reported", async () => {
    const dir = mkActive("m3", [{ id: "u1" }]);
    const r = await runMission({ dir, run: async () => ({ status: "done" }) });
    expect(r.wallClockMs).toBe(30 * 60 * 1000);
  });

  it("an explicit caller budget is honoured verbatim", async () => {
    const dir = mkActive("m4", [{ id: "u1" }]);
    const r = await runMission({ dir, run: async () => ({ status: "done" }), maxWallClockMs: 1234 });
    expect(r.wallClockMs).toBe(1234);
  });
});

describe("P5 — back-compat: explicit window still wins, thresholds unchanged", () => {
  it("caller-supplied windowTokens beats the registry", async () => {
    const dir = mkActive("m5", [{ id: "u1" }]);
    const r = await runMission({
      dir,
      run: async () => ({ status: "done" }),
      modelId: "glm-5.3",
      usedTokens: 900,
      windowTokens: 1000,
    });
    expect(r.contextWindow.window).toBe(1000);
    expect(r.contextWindow.source).toBe("caller");
    expect(r.boundary.level).toBe("hard");
  });

  it("65 / 75 / 85 thresholds are byte-identical", () => {
    expect(S.shouldHandoff({ usedTokens: 640, windowTokens: 1000 }).shouldHandoff).toBe(false);
    expect(S.shouldHandoff({ usedTokens: 650, windowTokens: 1000 }).level).toBe("soft");
    expect(S.shouldHandoff({ usedTokens: 760, windowTokens: 1000 }).level).toBe("warn");
    expect(S.shouldHandoff({ usedTokens: 900, windowTokens: 1000 }).level).toBe("hard");
    expect(S.shouldHandoff({ usedTokens: 100, windowTokens: 1000 }).reason).toBe("within budget");
  });
});
