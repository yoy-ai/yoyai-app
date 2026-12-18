/**
 * AME Session Boundary — Wave G7 tests
 *
 * Verifies checkpoint & handoff at context/session limits:
 *   - shouldHandoff(): 65/75/85% thresholds + wall-clock budget
 *   - buildHandoff(): compact, ledger-derived, correct resume cursor
 *   - formatHandoff(): markdown for the next session's prompt
 *   - checkpoint(): writes handoff.json only when handing off
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { rmTmpDir } from "../helpers/tmp-dir.js";

const require = createRequire(import.meta.url);
const { MissionStore } = require("../../runtime/ame/mission-store.js");
const S = require("../../runtime/ame/session-boundary.js");

let root;

function mkStore(plan) {
  const dir = path.join(root, "m1");
  const ms = new MissionStore({ dir, id: "m1" });
  ms.create({ objective: "ship the thing", plan });
  return ms;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "ame-g7-"));
});
afterEach(() => {
  rmTmpDir(root);
});

describe("shouldHandoff — thresholds", () => {
  it("ok below 65%", () => {
    expect(S.shouldHandoff({ usedTokens: 100, windowTokens: 1000 }).level).toBe("ok");
    expect(S.shouldHandoff({ usedTokens: 100, windowTokens: 1000 }).shouldHandoff).toBe(false);
  });
  it("soft at 65%", () => {
    const d = S.shouldHandoff({ usedTokens: 650, windowTokens: 1000 });
    expect(d.shouldHandoff).toBe(true);
    expect(d.level).toBe("soft");
  });
  it("warn at 75%", () => expect(S.shouldHandoff({ usedTokens: 760, windowTokens: 1000 }).level).toBe("warn"));
  it("hard at 85%", () => expect(S.shouldHandoff({ usedTokens: 900, windowTokens: 1000 }).level).toBe("hard"));
  it("hard when wall-clock budget exhausted", () => {
    const d = S.shouldHandoff({ usedTokens: 0, windowTokens: 1000, elapsedMs: 5000, maxWallClockMs: 5000 });
    expect(d.shouldHandoff).toBe(true);
    expect(d.reason).toMatch(/wall-clock/);
  });
});

describe("buildHandoff — ledger-derived", () => {
  it("carries objective, progress, cursor, parked/blocked", async () => {
    const store = mkStore([{ id: "u1" }, { id: "u2" }, { id: "u3" }]);
    const { UnitExecutor } = require("../../runtime/ame/unit-executor.js");
    const ex = new UnitExecutor({ store, run: async () => ({ status: "done" }) });
    await ex.execute("u1");
    store.parkUnit("u2", "needs key");
    const note = S.buildHandoff(store, { level: "warn", reason: "context ≥ 75%" });
    expect(note.objective).toBe("ship the thing");
    expect(note.progress.done).toBe(1);
    expect(note.parked).toContain("u2");
    expect(note.next).toBeTruthy();
    expect(note.suspend).toBe(true);
  });

  it("formatHandoff produces markdown", () => {
    const store = mkStore([{ id: "u1", title: "do it" }]);
    const note = S.buildHandoff(store, { level: "soft", reason: "ctx" });
    const md = S.formatHandoff(note);
    expect(md).toMatch(/AME Handoff/);
    expect(md).toMatch(/Objective:/);
    expect(md).toMatch(/Next runnable:/);
  });
});

describe("checkpoint — persist only when handing off", () => {
  it("writes handoff.json when threshold crossed", () => {
    const store = mkStore([{ id: "u1" }]);
    const r = S.checkpoint(store, { usedTokens: 900, windowTokens: 1000 });
    expect(r.decision.shouldHandoff).toBe(true);
    expect(r.handoffPath).toBeTruthy();
    expect(fs.existsSync(path.join(store.dir, "handoff.json"))).toBe(true);
  });
  it("does NOT write when within budget", () => {
    const store = mkStore([{ id: "u1" }]);
    const r = S.checkpoint(store, { usedTokens: 100, windowTokens: 1000 });
    expect(r.decision.shouldHandoff).toBe(false);
    expect(r.handoffPath).toBeNull();
    expect(fs.existsSync(path.join(store.dir, "handoff.json"))).toBe(false);
  });
});
