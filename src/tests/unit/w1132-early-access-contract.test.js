// w1132-early-access-contract.test.js — the free-launch contract, pinned.
//
// Boss directive 2026-12-02: YOY ships as a free app during early access.
// The Launch Bible billing skeleton stays in the repo but must be fully
// dormant: no trial clock, no quota, no wall, no meter, no nudge, no
// trials, no sub-agents, no judge. One flag (entitlements.isEarlyAccess,
// env-overridable) owns the switch; this file pins BOTH sides:
//   - early access on  -> everything free, every sales surface silent
//   - early access off -> the legacy billing behaviour is intact
// vitest.config.js pins YOY_EARLY_ACCESS=0 for the legacy suite, so every
// existing entitlement test keeps exercising the paid path. THIS file sets
// the env (or injects the flag) explicitly — explicit set beats the pin.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const { EntitlementGate } = require("../../account/entitlement-gate.js");
const { DeepTaskCounter } = require("../../account/deep-task-counter.js");
const { isEarlyAccess } = require("../../account/entitlements.js");

const DAY = 24 * 60 * 60 * 1000;

/**
 * Build a REAL gate + REAL counter in a temp dir, with the early-access flag
 * injected explicitly (never from env) so this suite is hermetic regardless
 * of how vitest pins the environment.
 */
function buildGate({ earlyAccess, tier = "free", mode = "enforce" } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w1132-"));
  const counter = new DeepTaskCounter({
    storePath: path.join(dir, "ledger.json"),
    dailyLimit: 5,
    clock: () => 1000,
  });
  const gate = new EntitlementGate({
    counter,
    accountManager: { getTier: () => tier },
    mode,
    clock: () => 1000,
    earlyAccess,
  });
  return { gate, counter, dir };
}

describe("w1132 — early access: the free-launch contract", () => {
  let envBefore;

  beforeEach(() => {
    envBefore = process.env.YOY_EARLY_ACCESS;
    delete process.env.YOY_EARLY_ACCESS;
  });

  afterEach(() => {
    if (envBefore === undefined) delete process.env.YOY_EARLY_ACCESS;
    else process.env.YOY_EARLY_ACCESS = envBefore;
  });

  // ── the flag itself ─────────────────────────────────────────────────────
  it("isEarlyAccess(): default true, env can only turn it OFF", () => {
    delete process.env.YOY_EARLY_ACCESS;
    expect(isEarlyAccess()).toBe(true);
    for (const off of ["0", "false", "off"]) {
      process.env.YOY_EARLY_ACCESS = off;
      expect(isEarlyAccess()).toBe(false);
    }
    process.env.YOY_EARLY_ACCESS = "1";
    expect(isEarlyAccess()).toBe(true);
  });

  // ── the gate: nothing blocks, nothing meters, nothing sells ────────────
  it("enforce mode + early access: 10 deep tasks, all allowed, none metered", () => {
    const { gate } = buildGate({ earlyAccess: true, mode: "enforce" });
    for (let n = 1; n <= 10; n++) {
      gate.beginUserTurn(`t${n}`);
      const d = gate.checkTool("mouse_click", { taskKey: `t${n}` });
      expect(d.allow).toBe(true);
      expect(d.metered).toBe(false);
      expect(d.reason).toBe("early_access");
      expect(d.unlimited).toBe(true);
    }
  });

  it("getAccess(): unlimited, reason early_access, no trial dates", () => {
    const { gate } = buildGate({ earlyAccess: true });
    const a = gate.getAccess();
    expect(a.unlimited).toBe(true);
    expect(a.reason).toBe("early_access");
    expect(a.trialEndsAt).toBeNull();
    expect(a.trialDaysLeft).toBe(0);
    expect(a.limit).toBeNull();
  });

  it("getMeter(): invisible", () => {
    const { gate } = buildGate({ earlyAccess: true });
    const m = gate.getMeter();
    expect(m.visible).toBe(false);
    expect(m.earlyAccess).toBe(true);
  });

  it("startTrial(): refused — there is no Pro to trial", () => {
    const { gate } = buildGate({ earlyAccess: true });
    const r = gate.startTrial({});
    expect(r.success).toBe(false);
    expect(r.started).toBe(false);
    expect(r.reason).toBe("early_access_no_trials");
  });

  it("getNudgeContext(): all-null — selectPlacement() can pick nothing", () => {
    const { gate } = buildGate({ earlyAccess: true });
    const c = gate.getNudgeContext();
    expect(c.earlyAccess).toBe(true);
    expect(c.freeEndsAt).toBeNull();
    expect(c.trialEndsAt).toBeNull();
    expect(c.referralAwardedAt).toBeNull();
    expect(c.tasksCompletedToday).toBe(0);
    expect(c.justCompletedTask).toBe(false);
    expect(c.unlimited).toBe(true);
  });

  it("the trial clock never starts on its own during early access", () => {
    const { gate, counter } = buildGate({ earlyAccess: true });
    gate.getAccess(); // the pre-early code started the clock here
    gate.beginUserTurn("t1");
    gate.checkTool("mouse_click", { taskKey: "t1" });
    expect(counter.getStatus().trialStartedAt).toBeNull();
  });

  // ── the off side: flipping the env brings the billing path back ────────
  it("flag off: the legacy auto-trial path is intact (guard against silent breakage)", () => {
    const { gate } = buildGate({ earlyAccess: false, mode: "enforce" });
    // Legacy behaviour (w115 §3): getAccess() auto-starts the 14-day trial
    // clock on a fresh install — unlimited during the window.
    const a = gate.getAccess();
    expect(a.unlimited).toBe(true);
    expect(a.reason).toBe("trial");
    expect(a.limit).toBeNull();
    const m = gate.getMeter();
    expect(m.visible).toBe(false);
  });
});
