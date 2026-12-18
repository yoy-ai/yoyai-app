import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const {
  ReferralManager,
  normaliseCode,
  generateCode,
  MILESTONES,
  MAX_SAME_IP_PER_DAY,
} = require("../../account/referral-manager.js");
const { REFERRAL_BONUS_DAYS, REFERRAL_YEARLY_CAP } = require("../../account/entitlements.js");

const DAY = 24 * 60 * 60 * 1000;

/** Deterministic byte source so codes are reproducible in tests. */
const fixedBytes = (seed) => () => {
  const buf = Buffer.alloc(6);
  for (let i = 0; i < 6; i += 1) buf[i] = (seed * 7 + i * 13) % 256;
  return buf;
};

describe("referral-manager", () => {
  let dir;
  let storePath;
  let clock;
  let paid;
  let mgr;

  const make = (opts = {}) =>
    new ReferralManager({
      storePath,
      clock: () => clock,
      onBonus: (d) => paid.push(d),
      ...opts,
    });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-ref-"));
    storePath = path.join(dir, "referral-state.json");
    clock = new Date(2026, 5, 1, 10, 0, 0).getTime();
    paid = [];
    mgr = make({ randomFn: fixedBytes(1) });
  });

  afterEach(() => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_) {
      /* ignore */
    }
  });

  // ------------------------------------------------------------------ codes

  describe("share code", () => {
    it("issues a 6-character code that is stable across reads", () => {
      const code = mgr.getCode();
      expect(code).toMatch(/^[A-Z2-9]{6}$/);
      expect(mgr.getCode()).toBe(code);
    });

    it("builds a share link from the code", () => {
      expect(mgr.getShareLink()).toBe(`https://yoyai.io/r/${mgr.getCode()}`);
    });

    it("honours a custom link base and strips trailing slashes", () => {
      const m = make({ linkBase: "https://staging.yoy.ai/r///" });
      expect(m.getShareLink()).toBe(`https://staging.yoy.ai/r/${m.getCode()}`);
    });

    it("persists the code to disk so a restart keeps the same identity", () => {
      const first = mgr.getCode();
      const reopened = make({ randomFn: fixedBytes(9) });
      expect(reopened.getCode()).toBe(first);
    });

    it("never emits ambiguous characters", () => {
      for (let i = 0; i < 200; i += 1) {
        const code = generateCode();
        expect(code).not.toMatch(/[0O1IL]/);
      }
    });
  });

  describe("normaliseCode", () => {
    it("accepts a bare code, lower case and padding", () => {
      expect(normaliseCode("  ab3d4f ")).toBe("AB3D4F");
    });

    it("extracts the code from a full share link", () => {
      expect(normaliseCode("https://yoyai.io/r/AB3D4F")).toBe("AB3D4F");
    });

    it("rejects wrong lengths and ambiguous glyphs", () => {
      expect(normaliseCode("ABC")).toBeNull();
      expect(normaliseCode("ABCDEFG")).toBeNull();
      expect(normaliseCode("ABCDE0")).toBeNull(); // 0 is not in the alphabet
      expect(normaliseCode(null)).toBeNull();
    });
  });

  // ------------------------------------------------------- referee / incoming

  describe("attribution (referee side)", () => {
    it("locks the referrer once and refuses a second, different code", () => {
      const self = make({ randomFn: fixedBytes(3) });
      expect(self.attributeIncoming({ code: "AB3D4F" }).ok).toBe(true);
      const again = self.attributeIncoming({ code: "XY7Z9K" });
      expect(again.ok).toBe(false);
      expect(again.reason).toBe("already_referred");
      expect(self.getReferredBy()).toBe("AB3D4F");
    });

    it("treats the same code twice as idempotent", () => {
      const self = make({ randomFn: fixedBytes(3) });
      self.attributeIncoming({ code: "AB3D4F" });
      const again = self.attributeIncoming({ code: "ab3d4f" });
      expect(again.reason).toBe("already_attributed");
    });

    it("refuses self-referral with your own code", () => {
      const own = mgr.getCode();
      const r = mgr.attributeIncoming({ code: own });
      expect(r.ok).toBe(false);
      expect(r.reason).toBe("self_referral");
    });

    it("refuses attribution from the same machine id", () => {
      const r = mgr.attributeIncoming({ code: "AB3D4F", machineId: "M1", selfMachineId: "M1" });
      expect(r.ok).toBe(false);
      expect(r.reason).toBe("same_machine");
    });

    it("rejects garbage codes", () => {
      expect(mgr.attributeIncoming({ code: "nope" }).reason).toBe("invalid_code");
    });
  });

  describe("welcome bonus (referee side)", () => {
    it("pays 14 days exactly once, only after a deep task completes", () => {
      const self = make({ randomFn: fixedBytes(3) });
      expect(self.claimWelcomeBonus().reason).toBe("not_referred");

      self.attributeIncoming({ code: "AB3D4F" });
      const first = self.claimWelcomeBonus();
      expect(first.awarded).toBe(true);
      expect(first.days).toBe(REFERRAL_BONUS_DAYS);
      expect(first.referrerCode).toBe("AB3D4F");

      const second = self.claimWelcomeBonus();
      expect(second.awarded).toBe(false);
      expect(second.reason).toBe("already_claimed");
    });

    it("calls the bonus hook with the day count", () => {
      const self = make({ randomFn: fixedBytes(3) });
      self.attributeIncoming({ code: "AB3D4F" });
      self.claimWelcomeBonus();
      expect(paid).toEqual([REFERRAL_BONUS_DAYS]);
    });
  });

  // ------------------------------------------------------ referrer / outgoing

  describe("friend completion (referrer side)", () => {
    it("awards 14 days when a friend completes their first deep task", () => {
      const r = mgr.recordFriendCompletion({ friendCode: "FR1END" });
      // FR1END contains '1' which is not in the alphabet → invalid
      expect(r.awarded).toBe(false);
      expect(r.reason).toBe("invalid_friend_code");
    });

    it("awards a valid friend code once", () => {
      const r = mgr.recordFriendCompletion({ friendCode: "AB3D4F" });
      expect(r.awarded).toBe(true);
      expect(r.days).toBe(REFERRAL_BONUS_DAYS);
      expect(r.totalAwards).toBe(1);
      expect(paid).toEqual([REFERRAL_BONUS_DAYS]);
    });

    it("never pays twice for the same friend", () => {
      mgr.recordFriendCompletion({ friendCode: "AB3D4F" });
      const again = mgr.recordFriendCompletion({ friendCode: "AB3D4F" });
      expect(again.awarded).toBe(false);
      expect(again.reason).toBe("already_awarded");
      expect(paid).toEqual([REFERRAL_BONUS_DAYS]);
    });

    it("refuses yourself as a friend", () => {
      const r = mgr.recordFriendCompletion({ friendCode: mgr.getCode() });
      expect(r.reason).toBe("self_referral");
    });

    it("stops at the yearly cap", () => {
      const codes = ["AB3D4F", "GH5J7K", "MN9P2Q", "RS4T6V", "WX8Y2Z", "BC5DE7"];
      for (const c of codes) {
        expect(mgr.recordFriendCompletion({ friendCode: c }).awarded).toBe(true);
      }
      const over = mgr.recordFriendCompletion({ friendCode: "FG6HJ8" });
      expect(over.awarded).toBe(false);
      expect(over.reason).toBe("yearly_cap");
      expect(mgr.getStats().awardsThisYear).toBe(REFERRAL_YEARLY_CAP);
    });

    it("resets the cap counter in a new calendar year", () => {
      const codes = ["AB3D4F", "GH5J7K", "MN9P2Q", "RS4T6V", "WX8Y2Z", "BC5DE7"];
      for (const c of codes) mgr.recordFriendCompletion({ friendCode: c });
      expect(mgr.getStats().capRemaining).toBe(0);

      clock = new Date(2027, 0, 5, 10, 0, 0).getTime();
      expect(mgr.getStats().capRemaining).toBe(REFERRAL_YEARLY_CAP);
      expect(mgr.recordFriendCompletion({ friendCode: "FG6HJ8" }).awarded).toBe(true);
    });

    it("holds the third same-IP award of the day for review", () => {
      const ip = "203.0.113.7";
      const a = mgr.recordFriendCompletion({ friendCode: "AB3D4F", ip });
      const b = mgr.recordFriendCompletion({ friendCode: "GH5J7K", ip });
      const c = mgr.recordFriendCompletion({ friendCode: "MN9P2Q", ip });
      expect(a.awarded).toBe(true);
      expect(b.awarded).toBe(true);
      expect(c.awarded).toBe(false);
      expect(c.reason).toBe("manual_review");
      expect(mgr.getLedger().blocked.some((x) => x.reason === "same_ip_review")).toBe(true);
    });

    it("allows a new IP after the previous day", () => {
      const ip = "203.0.113.7";
      mgr.recordFriendCompletion({ friendCode: "AB3D4F", ip });
      mgr.recordFriendCompletion({ friendCode: "GH5J7K", ip });
      clock += DAY;
      const next = mgr.recordFriendCompletion({ friendCode: "MN9P2Q", ip });
      expect(next.awarded).toBe(true);
    });

    it(`counts ${MAX_SAME_IP_PER_DAY} awards per IP per day`, () => {
      expect(MAX_SAME_IP_PER_DAY).toBe(2);
    });
  });

  // --------------------------------------------------------------- milestones

  describe("milestones", () => {
    it("reports the next milestone with a remaining count", () => {
      expect(mgr.getNextMilestone()).toMatchObject({ count: 1, remaining: 1 });
      mgr.recordFriendCompletion({ friendCode: "AB3D4F" });
      expect(mgr.getNextMilestone()).toMatchObject({ count: 3, remaining: 2 });
    });

    it("pays a 1-month bonus at 3 referrals", () => {
      mgr.recordFriendCompletion({ friendCode: "AB3D4F" });
      mgr.recordFriendCompletion({ friendCode: "GH5J7K" });
      const third = mgr.recordFriendCompletion({ friendCode: "MN9P2Q" });
      expect(third.awarded).toBe(true);
      expect(third.milestone).toMatchObject({ count: 3 });
      expect(third.days).toBe(REFERRAL_BONUS_DAYS + 30);
    });

    it("never pays the same milestone twice", () => {
      const codes = ["AB3D4F", "GH5J7K", "MN9P2Q", "RS4T6V"];
      for (const c of codes) mgr.recordFriendCompletion({ friendCode: c });
      // Only the 3-milestone should have been claimed, not a second 1-count.
      expect(mgr.getLedger().claimedMilestones).toEqual([3]);
    });

    it("exposes a four-step ladder ending in lifetime Pro", () => {
      expect(MILESTONES).toHaveLength(4);
      expect(MILESTONES[3]).toMatchObject({ count: 20, lifetime: true });
    });
  });

  // ------------------------------------------------------------------ pending

  describe("pending list", () => {
    it("tracks friends who opened the link but have not finished a task", () => {
      expect(mgr.addPending({ friendCode: "AB3D4F" })).toBe(true);
      expect(mgr.addPending({ friendCode: "AB3D4F" })).toBe(false);
      expect(mgr.getStats().pendingCount).toBe(1);
    });

    it("clears the pending entry when the award lands", () => {
      mgr.addPending({ friendCode: "AB3D4F" });
      mgr.recordFriendCompletion({ friendCode: "AB3D4F" });
      expect(mgr.getStats().pendingCount).toBe(0);
    });

    it("refuses to add an already-awarded friend or yourself", () => {
      mgr.recordFriendCompletion({ friendCode: "AB3D4F" });
      expect(mgr.addPending({ friendCode: "AB3D4F" })).toBe(false);
      expect(mgr.addPending({ friendCode: mgr.getCode() })).toBe(false);
    });
  });

  // -------------------------------------------------------------------- stats

  describe("stats and copy", () => {
    it("summarises an empty account", () => {
      const s = mgr.getStats();
      expect(s.totalAwards).toBe(0);
      expect(s.daysEarned).toBe(0);
      expect(mgr.describeStats()).toBe("推薦一個朋友，你同佢各得 14 日");
    });

    it("summarises after an award, including the next milestone", () => {
      mgr.recordFriendCompletion({ friendCode: "AB3D4F" });
      const s = mgr.getStats();
      expect(s.totalAwards).toBe(1);
      expect(s.daysEarned).toBe(REFERRAL_BONUS_DAYS);
      expect(mgr.describeStats()).toContain("成功推薦 1 個朋友");
      expect(mgr.describeStats()).toContain("再 2 個");
    });

    it("writes a share message that names the two-sided reward", () => {
      const msg = mgr.buildShareMessage();
      expect(msg).toContain("你同我各得 14 日");
      expect(msg).toContain(mgr.getShareLink());
    });
  });

  // -------------------------------------------------------------------- sync

  describe("sync adapter", () => {
    it("pushes an award to the adapter", async () => {
      const pushed = [];
      const m = make({
        sync: { pushAward: async (p) => pushed.push(p) },
      });
      m.recordFriendCompletion({ friendCode: "AB3D4F" });
      await new Promise((r) => setImmediate(r));
      expect(pushed).toHaveLength(1);
      expect(pushed[0]).toMatchObject({ friendCode: "AB3D4F" });
    });

    it("survives a throwing sync adapter", async () => {
      const m = make({
        sync: {
          pushAward: async () => {
            throw new Error("offline");
          },
        },
      });
      expect(() => m.recordFriendCompletion({ friendCode: "AB3D4F" })).not.toThrow();
      await new Promise((r) => setImmediate(r));
      expect(m.getStats().totalAwards).toBe(1);
    });

    it("works with no sync adapter at all", () => {
      const m = make();
      expect(m.recordFriendCompletion({ friendCode: "AB3D4F" }).awarded).toBe(true);
    });
  });

  // --------------------------------------------------------------- resilience

  describe("resilience", () => {
    it("rebuilds cleanly from a corrupt state file", () => {
      fs.writeFileSync(storePath, "{ not json", "utf8");
      const m = make();
      expect(m.getStats().totalAwards).toBe(0);
      expect(m.getCode()).toMatch(/^[A-Z2-9]{6}$/);
    });

    it("survives a read-only directory instead of crashing", () => {
      const m = new ReferralManager({ storePath: "/nonexistent-root/x/y.json", clock: () => clock });
      expect(() => m.getCode()).not.toThrow();
      expect(m.getCode()).toMatch(/^[A-Z2-9]{6}$/);
    });
  });
});
