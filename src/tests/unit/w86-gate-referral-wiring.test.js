import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const { EntitlementGate } = require("../../account/entitlement-gate.js");
const { DeepTaskCounter } = require("../../account/deep-task-counter.js");
const { ReferralManager } = require("../../account/referral-manager.js");
const { REFERRAL_BONUS_DAYS, FULL_TRIAL_DAYS } = require("../../account/entitlements.js");

const DAY = 24 * 60 * 60 * 1000;

/**
 * These tests cover the SEAM between the referral engine and the billing gate.
 * The engine tests (w86) prove the rules; these prove the wiring actually fires
 * once, at the right moment, and never double-pays.
 */
describe("gate <-> referral wiring", () => {
  let dir;
  let storePath;
  let referralPath;
  let clock;
  let counter;
  let referral;
  let gate;

  const build = (opts = {}) => {
    try {
      fs.rmSync(storePath, { force: true });
      fs.rmSync(referralPath, { force: true });
    } catch (_) {
      /* first run */
    }
    counter = new DeepTaskCounter({ storePath, dailyLimit: 5, clock: () => clock });
    // Expired trial by default → we are testing the free daily quota path.
    if (!opts.freshTrial) counter.ensureTrialStarted(clock - 60 * DAY);
    referral = new ReferralManager({ storePath: referralPath, clock: () => clock });
    gate = new EntitlementGate({
      counter,
      referral,
      accountManager: { getTier: () => opts.tier || "free" },
      mode: "enforce",
      clock: () => clock,
    });
    return gate;
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-wire-"));
    storePath = path.join(dir, "ledger.json");
    referralPath = path.join(dir, "referral-state.json");
    clock = new Date(2026, 5, 1, 10, 0, 0).getTime();
    build();
  });

  afterEach(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_) {
      /* ignore */
    }
  });

  const tool = (name = "mouse_click") => name;

  it("does nothing when the machine was never referred", () => {
    gate.beginUserTurn("t1");
    const d = gate.checkTool(tool(), { taskKey: "t1" });
    expect(d.metered).toBe(true);
    expect(counter.getBonusDays()).toBe(0);
  });

  it("pays the 14-day welcome bonus on the FIRST deep task, not before", () => {
    gate.attributeReferral("AB3D4F");

    // Attributing alone must not pay anything.
    expect(counter.getBonusDays()).toBe(0);

    gate.beginUserTurn("t1");
    gate.checkTool(tool(), { taskKey: "t1" });

    expect(counter.getBonusDays()).toBe(REFERRAL_BONUS_DAYS);
  });

  it("extends the trial end by exactly 14 days after attribution", () => {
    // Fresh trial so the window is measurable.
    build({ freshTrial: true });
    const before = gate.getAccess().trialDaysLeft;

    gate.attributeReferral("AB3D4F");
    gate.beginUserTurn("t1");
    gate.checkTool(tool(), { taskKey: "t1" });

    const after = gate.getAccess();
    expect(after.unlimited).toBe(true);
    expect(after.trialDaysLeft).toBeGreaterThanOrEqual(before + REFERRAL_BONUS_DAYS - 1);
    expect(after.trialDaysLeft).toBeLessThanOrEqual(FULL_TRIAL_DAYS + REFERRAL_BONUS_DAYS);
  });

  it("never pays twice, even across many deep tasks", () => {
    gate.attributeReferral("AB3D4F");
    for (let i = 0; i < 6; i += 1) {
      gate.beginUserTurn(`t${i}`);
      gate.checkTool(tool(), { taskKey: `t${i}` });
      clock += 31 * 60 * 1000; // past the follow-up window → new task each time
    }
    expect(counter.getBonusDays()).toBe(REFERRAL_BONUS_DAYS);
  });

  it("does not fire again when a follow-up reuses the same unit", () => {
    gate.attributeReferral("AB3D4F");
    gate.beginUserTurn("t1");
    gate.checkTool(tool(), { taskKey: "t1" });
    const afterFirst = counter.getBonusDays();

    // Same task, inside the follow-up window → reuse, no new unit.
    gate.checkTool(tool(), { taskKey: "t1" });
    expect(counter.getBonusDays()).toBe(afterFirst);
  });

  it("counts a fresh unit created after the window as a real second task", () => {
    gate.attributeReferral("AB3D4F");
    gate.beginUserTurn("t1");
    gate.checkTool(tool(), { taskKey: "t1" });
    expect(counter.getBonusDays()).toBe(REFERRAL_BONUS_DAYS);

    // W115: the award is now REAL 14 days of full access (it used to be
    // anchored to the original trial start, so an award to a user whose window
    // had already closed granted zero days — see entitlements.evaluateAccess).
    // While that window runs, a distinct task is allowed and is NOT metered
    // against the 5/day quota, which is the whole point of "full access".
    clock += 31 * 60 * 1000;
    gate.beginUserTurn("t2");
    const d = gate.checkTool(tool(), { taskKey: "t2" });
    expect(d.allow).toBe(true);
    expect(d.unlimited).toBe(true);
    expect(d.metered).toBe(false);
    // Bonus still only once.
    expect(counter.getBonusDays()).toBe(REFERRAL_BONUS_DAYS);

    // When the 14 bonus days are spent, normal metering resumes — the award
    // expires like every other window and is not a permanent free pass.
    clock += (REFERRAL_BONUS_DAYS + 1) * DAY;
    gate.beginUserTurn("t3");
    const after = gate.checkTool(tool(), { taskKey: "t3" });
    expect(after.unlimited).toBe(false);
    expect(after.metered).toBe(true);
  });

  it("survives a referral manager that throws on claim", () => {
    const hostile = {
      claimWelcomeBonus: () => {
        throw new Error("boom");
      },
      getStats: () => {
        throw new Error("boom");
      },
      attributeIncoming: () => {
        throw new Error("boom");
      },
      recordFriendCompletion: () => {
        throw new Error("boom");
      },
    };
    gate = new EntitlementGate({
      counter,
      referral: hostile,
      accountManager: { getTier: () => "free" },
      mode: "enforce",
      clock: () => clock,
    });
    gate.beginUserTurn("t1");
    expect(() => gate.checkTool(tool(), { taskKey: "t1" })).not.toThrow();
    expect(gate.getReferralStats()).toBeNull();
    expect(gate.attributeReferral("AB3D4F").ok).toBe(false);
    expect(gate.recordReferralCompletion({ friendCode: "AB3D4F" }).awarded).toBe(false);
  });

  it("exposes share link and stats through the gate", () => {
    const stats = gate.getReferralStats();
    expect(stats.code).toMatch(/^[A-Z2-9]{6}$/);
    expect(stats.link).toContain(stats.code);
    expect(stats.totalAwards).toBe(0);
    expect(stats.daysEarned).toBe(0);
  });

  it("records a referrer-side completion and pays the reward", () => {
    const before = counter.getBonusDays();
    const r = gate.recordReferralCompletion({ friendCode: "GH5J7K" });
    expect(r.awarded).toBe(true);
    expect(r.days).toBe(REFERRAL_BONUS_DAYS);
    expect(counter.getBonusDays()).toBe(before + REFERRAL_BONUS_DAYS);
    expect(gate.getReferralStats().totalAwards).toBe(1);
  });

  it("refuses self-referral at the gate boundary", () => {
    const own = gate.getReferralStats().code;
    const r = gate.attributeReferral(own);
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("self_referral");
  });
});
