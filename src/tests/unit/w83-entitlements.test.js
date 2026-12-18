import { describe, it, expect } from "vitest";

const {
  resolveTier,
  computeTrialEnd,
  extendAccess,
  evaluateAccess,
  describeAccess,
  DAY_MS,
  FREE_DAILY_DEEP_TASK_LIMIT,
  FULL_TRIAL_DAYS,
  REFERRAL_BONUS_DAYS,
} = require("../../account/entitlements.js");

describe("entitlements", () => {
  describe("resolveTier", () => {
    it("resolves paid and legacy tiers to pro", () => {
      for (const t of ["pro", "PRO", "beta", "ultimate", "pro_family", "ultimate_family", "family", "team"]) {
        expect(resolveTier(t)).toBe("pro");
      }
    });
    it("resolves everything else to free", () => {
      for (const t of ["free", "FREE", "", null, undefined, "trial", 42]) {
        expect(resolveTier(t)).toBe("free");
      }
    });
  });

  describe("computeTrialEnd", () => {
    it("is 14 days from start", () => {
      const start = Date.UTC(2026, 0, 1);
      expect(computeTrialEnd(start).getTime()).toBe(start + FULL_TRIAL_DAYS * DAY_MS);
    });
    it("adds bonus days on top", () => {
      const start = Date.UTC(2026, 0, 1);
      expect(computeTrialEnd(start, REFERRAL_BONUS_DAYS).getTime()).toBe(start + (FULL_TRIAL_DAYS + 14) * DAY_MS);
    });
    it("ignores negative or non-numeric bonus", () => {
      const start = Date.UTC(2026, 0, 1);
      expect(computeTrialEnd(start, -5).getTime()).toBe(start + FULL_TRIAL_DAYS * DAY_MS);
      expect(computeTrialEnd(start, "x").getTime()).toBe(start + FULL_TRIAL_DAYS * DAY_MS);
    });
  });

  describe("extendAccess", () => {
    it("extends from a future expiry (no lost days)", () => {
      const now = Date.UTC(2026, 0, 1);
      const current = now + 5 * DAY_MS;
      expect(extendAccess(current, 14, now).getTime()).toBe(current + 14 * DAY_MS);
    });
    it("extends from now when already expired", () => {
      const now = Date.UTC(2026, 0, 1);
      const expired = now - 30 * DAY_MS;
      expect(extendAccess(expired, 14, now).getTime()).toBe(now + 14 * DAY_MS);
    });
    it("handles a null expiry", () => {
      const now = Date.UTC(2026, 0, 1);
      expect(extendAccess(null, 14, now).getTime()).toBe(now + 14 * DAY_MS);
    });
  });

  describe("evaluateAccess", () => {
    const now = Date.UTC(2026, 5, 1);
    const startedJustNow = now - DAY_MS; // 1 day into trial
    const startedLongAgo = now - 60 * DAY_MS; // trial long over

    it("gives paid users unlimited access", () => {
      const a = evaluateAccess({ tier: "pro", now });
      expect(a.unlimited).toBe(true);
      expect(a.reason).toBe("paid");
      expect(a.remaining).toBeNull();
      expect(a.limit).toBeNull();
    });

    it("gives full access inside the 14-day window", () => {
      const a = evaluateAccess({ tier: "free", trialStartedAt: startedJustNow, now });
      expect(a.unlimited).toBe(true);
      expect(a.reason).toBe("trial");
      expect(a.trialDaysLeft).toBe(13);
    });

    it("holds full access through accumulated referral bonus", () => {
      const a = evaluateAccess({
        tier: "free",
        trialStartedAt: startedLongAgo,
        bonusDays: 60,
        now,
      });
      expect(a.unlimited).toBe(true);
      expect(a.reason).toBe("trial");
    });

    it("falls to the daily quota after the window", () => {
      const a = evaluateAccess({ tier: "free", trialStartedAt: startedLongAgo, now, consumedToday: 2 });
      expect(a.unlimited).toBe(false);
      expect(a.reason).toBe("free_quota");
      expect(a.limit).toBe(FREE_DAILY_DEEP_TASK_LIMIT);
      expect(a.used).toBe(2);
      expect(a.remaining).toBe(FREE_DAILY_DEEP_TASK_LIMIT - 2);
      expect(a.trialDaysLeft).toBe(0);
    });

    it("reports exhaustion at exactly the limit", () => {
      const a = evaluateAccess({
        tier: "free",
        trialStartedAt: startedLongAgo,
        now,
        consumedToday: FREE_DAILY_DEEP_TASK_LIMIT,
      });
      expect(a.reason).toBe("free_exhausted");
      expect(a.remaining).toBe(0);
    });

    it("never returns a negative remainder", () => {
      const a = evaluateAccess({
        tier: "free",
        trialStartedAt: startedLongAgo,
        now,
        consumedToday: 99,
      });
      expect(a.remaining).toBe(0);
    });

    it("treats a missing trial clock as free-quota (not accidental unlimited)", () => {
      const a = evaluateAccess({ tier: "free", now, consumedToday: 0 });
      expect(a.unlimited).toBe(false);
      expect(a.remaining).toBe(FREE_DAILY_DEEP_TASK_LIMIT);
    });

    it("honours a custom daily limit", () => {
      const a = evaluateAccess({ tier: "free", trialStartedAt: startedLongAgo, now, dailyLimit: 8, consumedToday: 3 });
      expect(a.limit).toBe(8);
      expect(a.remaining).toBe(5);
    });
  });

  describe("describeAccess", () => {
    it("produces distinct copy per state", () => {
      expect(describeAccess({ reason: "paid" })).toContain("無限");
      expect(describeAccess({ reason: "trial", trialDaysLeft: 4 })).toContain("4");
      expect(describeAccess({ reason: "free_quota", remaining: 3 })).toContain("3");
      expect(describeAccess({ reason: "free_exhausted" })).toContain("用完");
      expect(describeAccess(null)).toBe("");
    });
  });
});
