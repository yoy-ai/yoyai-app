import { describe, it, expect } from "vitest";

const {
  PRO_FEATURES,
  resolveTier,
  evaluateFeature,
  PRO_MONTHLY_USD,
  PRO_ANNUAL_USD,
  FULL_TRIAL_DAYS,
  PROMO_TRIAL_DAYS,
} = require("../../account/entitlements.js");
const { ProFeatureGate } = require("../../account/pro-feature-gate.js");

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse("2026-10-20T00:00:00Z");

/**
 * W159 — Pro feature gate (mission m-mvvw90pj unit ③).
 *
 * Pins the W158 pricing follow-up (entitlements constants must match the
 * Boss-approved $7.90/$79) and the new capability gate: NightShift/Daybreak/
 * overchain are Pro-only automation; trial opens them; free-after-trial does
 * not; media/AME labour stays metered by the Deep Task quota (out of scope
 * here by design — one rule, one home).
 */
describe("W159 — entitlements price constants match Boss-approved pricing", () => {
  it("monthly is $7.90 (W158)", () => {
    expect(PRO_MONTHLY_USD).toBe(7.9);
  });
  it("yearly is $79 (W158)", () => {
    expect(PRO_ANNUAL_USD).toBe(79);
  });
  it("trial structure unchanged: 14d full trial, 30d card-trial constant", () => {
    expect(FULL_TRIAL_DAYS).toBe(14);
    expect(PROMO_TRIAL_DAYS).toBe(30);
  });
});

describe("W159 — evaluateFeature (pure logic)", () => {
  it("paid Pro → allowed, reason pro", () => {
    const d = evaluateFeature({ feature: "nightshift", tier: "pro", now: T0 + 100 * DAY });
    expect(d.allowed).toBe(true);
    expect(d.reason).toBe("pro");
  });

  it("legacy grandfathered tier (beta) → allowed", () => {
    expect(resolveTier("beta")).toBe("pro");
    const d = evaluateFeature({ feature: "nightshift", tier: "beta", now: T0 + 100 * DAY });
    expect(d.allowed).toBe(true);
    expect(d.reason).toBe("pro");
  });

  it("free user inside 14-day trial → allowed via trial with days left", () => {
    const d = evaluateFeature({ feature: "nightshift", tier: "free", trialStartedAt: T0, now: T0 + 12 * DAY });
    expect(d.allowed).toBe(true);
    expect(d.reason).toBe("trial");
    expect(d.trialDaysLeft).toBe(2);
  });

  it("free user after trial → NOT allowed", () => {
    const d = evaluateFeature({ feature: "nightshift", tier: "free", trialStartedAt: T0, now: T0 + 20 * DAY });
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("free");
    expect(d.trialDaysLeft).toBe(0);
  });

  it("free user with no trial context → NOT allowed (never invents)", () => {
    const d = evaluateFeature({ feature: "nightshift", tier: "free", now: T0 });
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("free");
  });

  it("bonus days extend the feature trial window", () => {
    // day 15 is outside the base 14d trial; +14 referral bonus re-opens it
    const noBonus = evaluateFeature({
      feature: "nightshift",
      tier: "free",
      trialStartedAt: T0,
      bonusDays: 0,
      now: T0 + 15 * DAY,
    });
    const withBonus = evaluateFeature({
      feature: "nightshift",
      tier: "free",
      trialStartedAt: T0,
      bonusDays: 14,
      now: T0 + 15 * DAY,
    });
    expect(noBonus.allowed).toBe(false);
    expect(withBonus.allowed).toBe(true);
    expect(withBonus.trialDaysLeft).toBe(13);
  });
});

describe("W159 — ProFeatureGate (main-side guard)", () => {
  it("PRO_FEATURES set contains exactly the overnight automation features", () => {
    expect(PRO_FEATURES.has("nightshift")).toBe(true);
    expect(PRO_FEATURES.has("daybreak")).toBe(true);
    expect(PRO_FEATURES.has("overchain")).toBe(true);
    // Media/AME are quota-metered, NOT capability-gated:
    expect(PRO_FEATURES.has("media")).toBe(false);
    expect(PRO_FEATURES.has("ame")).toBe(false);
    expect(PRO_FEATURES.has("chat")).toBe(false);
  });

  it("trialing free user CAN arm nightshift", () => {
    const gate = new ProFeatureGate({
      accountManager: { getTier: () => "free", getTrialStartedAt: () => T0 },
      clock: () => T0 + 10 * DAY,
    });
    const d = gate.canUse("nightshift");
    expect(d.allowed).toBe(true);
    expect(d.reason).toBe("trial");
    expect(d.trialDaysLeft).toBe(4);
  });

  it("free-after-trial user CANNOT arm nightshift (no throw)", () => {
    const gate = new ProFeatureGate({
      accountManager: { getTier: () => "free", getTrialStartedAt: () => T0 },
      clock: () => T0 + 30 * DAY,
    });
    const d = gate.canUse("nightshift");
    expect(d.allowed).toBe(false);
    expect(d.reason).toBe("free");
  });

  it("paid Pro user CAN arm nightshift", () => {
    const gate = new ProFeatureGate({ accountManager: { getTier: () => "pro" } });
    expect(gate.canUse("nightshift").allowed).toBe(true);
    expect(gate.isPro()).toBe(true);
  });

  it("no accountManager at all → treated as free trial-less (deny, fail soft)", () => {
    const gate = new ProFeatureGate({});
    const d = gate.canUse("nightshift");
    expect(d.allowed).toBe(false);
  });

  it("accountManager WITHOUT trial methods → deny cleanly (no throw)", () => {
    const gate = new ProFeatureGate({ accountManager: { getTier: () => "free" } });
    expect(gate.canUse("daybreak").allowed).toBe(false);
  });

  it("accountManager throwing → FAIL OPEN (hard rule 1)", () => {
    const gate = new ProFeatureGate({
      accountManager: {
        getTier: () => {
          throw new Error("boom");
        },
      },
    });
    const d = gate.canUse("nightshift");
    expect(d.allowed).toBe(true);
    expect(d.reason).toBe("fail_open");
  });

  it("unknown feature → allowed (NOT gated), reason unknown", () => {
    const gate = new ProFeatureGate({ accountManager: { getTier: () => "free" } });
    const d = gate.canUse("totally_made_up");
    expect(d.allowed).toBe(true);
    expect(d.reason).toBe("unknown");
  });

  it("case-insensitive feature name", () => {
    const gate = new ProFeatureGate({ accountManager: { getTier: () => "pro" } });
    expect(gate.canUse("NightShift").allowed).toBe(true);
  });
});
