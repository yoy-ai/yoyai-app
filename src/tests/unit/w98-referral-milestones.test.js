"use strict";

/**
 * W98 — plan-aware referral MILESTONES (Launch Bible §6 / §9.6 / §5)
 *
 * W92 made the base award plan-aware (Free → days, Pro → $29 credit). The
 * milestone ladder above it stayed plan-blind, which produced two real bugs:
 *
 *   1. Pro users were UNDER-PAID. The whole ladder collapsed into one $29
 *      credit, so "10 referrals = +6 months Pro" (Bible §6) was paid as a
 *      single month. Value destroyed silently.
 *   2. Rung 20 ("lifetime Pro") was never acted on at all — `lifetime: true`
 *      was carried around and then ignored, so the biggest promise in the
 *      product paid exactly nothing. That is the silence Bible §5 forbids.
 *
 * These tests lock the fix: referral-manager DESCRIBES the milestone (it stays
 * plan-blind and billing-free, §9.6), referral-payout DECIDES the currency and
 * pays it — days for Free, stacked credit for Pro, a real grant for lifetime.
 */

import { describe, it, expect, beforeEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const { ReferralManager, MILESTONES } = require("../../account/referral-manager.js");
const { ReferralPayout, resolveAwardForm, REFERRAL_BONUS_DAYS } = require("../../account/referral-payout.js");

const NOW = Date.parse("2026-10-20T10:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

/** Referral codes are exactly 6 chars from the manager's restricted alphabet. */
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const codeFor = (i) => {
  const a = ALPHABET[i % ALPHABET.length];
  const b = ALPHABET[Math.floor(i / ALPHABET.length) % ALPHABET.length];
  return `Z${a}${b}QK7`.slice(0, 6);
};

// ───────────────────────────────────────────────────────────── helpers

function ledgerStub() {
  const calls = [];
  return {
    calls,
    addBonusDays(days) {
      calls.push(days);
      return calls.reduce((a, b) => a + b, 0);
    },
  };
}

/** Completion shape as returned by referral-manager.recordFriendCompletion(). */
function award(over = {}) {
  return {
    awarded: true,
    days: REFERRAL_BONUS_DAYS,
    baseDays: REFERRAL_BONUS_DAYS,
    milestoneDays: 0,
    milestoneMonths: 0,
    milestoneLifetime: false,
    milestone: null,
    totalAwards: 1,
    friendCode: "A7X9",
    ...over,
  };
}

/** Deterministic code bytes so the manager is reproducible. */
const fixedBytes = (seed) => () => {
  const buf = Buffer.alloc(6);
  for (let i = 0; i < 6; i += 1) buf[i] = (seed * 7 + i * 13) % 256;
  return buf;
};

// ─────────────────────────────────────────────────── the locked ladder (§6)

describe("W98 referral milestone ladder (Bible §6 — locked)", () => {
  it("keeps four rungs and the exact Bible counts", () => {
    expect(MILESTONES).toHaveLength(4);
    expect(MILESTONES.map((m) => m.count)).toEqual([1, 3, 10, 20]);
  });

  it("carries the Pro month value for rungs 3 and 10", () => {
    const three = MILESTONES.find((m) => m.count === 3);
    const ten = MILESTONES.find((m) => m.count === 10);
    expect(three.months).toBe(1);
    expect(ten.months).toBe(6);
  });

  it("marks only rung 20 as lifetime, and gives it no month count", () => {
    const twenty = MILESTONES.find((m) => m.count === 20);
    expect(twenty.lifetime).toBe(true);
    expect(twenty.months).toBeNull();
  });

  it("keeps rung 1 display-only so one friend never pays twice", () => {
    const one = MILESTONES.find((m) => m.count === 1);
    expect(one.bonus).toBe(false);
    expect(one.days).toBe(0);
  });
});

// ────────────────────────────── manager: describe, never decide currency

describe("W98 manager reports milestones structurally", () => {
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
      bytes: fixedBytes(3),
      ...opts,
    });

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w98-"));
    storePath = path.join(dir, "referral.json");
    clock = NOW;
    paid = [];
    mgr = make();
  });

  /**
   * Refer `n` distinct friends.
   *
   * Spread across calendar years on purpose: Bible §6 caps awards at 6 per
   * year, so rungs 10 and 20 are multi-year achievements by design. Jumping a
   * year every 6 awards is how a real promoter reaches them — a single-year
   * loop would just hit the cap and prove nothing.
   */
  const referN = (n) => {
    const out = [];
    for (let i = 0; i < n; i += 1) {
      const yearJump = Math.floor(i / 6); // 6 awards per calendar year
      clock = NOW + yearJump * 400 * DAY + i * DAY;
      out.push(
        mgr.recordFriendCompletion({
          friendCode: codeFor(i),
          ip: `10.0.${yearJump}.${i + 1}`,
          now: clock,
        }),
      );
    }
    return out;
  };

  it("reports no milestone on the first award", () => {
    const [first] = referN(1);
    expect(first.awarded).toBe(true);
    expect(first.milestoneMonths).toBe(0);
    expect(first.milestoneDays).toBe(0);
    expect(first.milestoneLifetime).toBe(false);
  });

  it("reports 1 Pro month on the third award, and still pays the day total", () => {
    const awards = referN(3);
    const third = awards[2];
    expect(third.milestone).toMatchObject({ count: 3 });
    expect(third.milestoneMonths).toBe(1);
    expect(third.milestoneDays).toBe(30);
    // Regression guard: the FREE-tier entitlement is unchanged (w86 contract).
    expect(third.days).toBe(REFERRAL_BONUS_DAYS + 30);
    expect(third.baseDays).toBe(REFERRAL_BONUS_DAYS);
  });

  it("reports 6 Pro months on the tenth award", () => {
    const awards = referN(10);
    expect(awards[9].milestoneMonths).toBe(6);
    expect(awards[9].milestoneDays).toBe(180);
  });

  it("reports lifetimePro on rung 20 instead of a silent no-op", () => {
    const awards = referN(20);
    const twenty = awards[19];
    expect(twenty.milestone).toMatchObject({ count: 20 });
    expect(twenty.milestoneLifetime).toBe(true);
    expect(twenty.milestoneMonths).toBe(0);
    // The lifetime rung adds no days — it is a grant, not a duration. Before
    // W98 this silently paid 0; now it is flagged so the payout can act.
    expect(twenty.milestoneDays).toBe(0);
    expect(twenty.days).toBe(REFERRAL_BONUS_DAYS);
  });

  it("stays plan-blind — the manager never mints a credit", () => {
    const awards = referN(3);
    const third = awards[2];
    expect(third).not.toHaveProperty("creditCents");
    expect(third).not.toHaveProperty("kind");
  });
});

// ───────────────────────────── payout: decide the currency, stack the value

describe("W98 resolveAwardForm stacks the milestone in the right currency", () => {
  it("pays a Pro user ONE month for rung 3 — award + milestone", () => {
    const form = resolveAwardForm({ plan: "pro", milestoneMonths: 1, now: NOW });
    expect(form.kind).toBe("credit");
    expect(form.creditCents).toBe(2900 * 2); // $29 award + $29 milestone
    expect(form.reason).toBe("pro_credit_with_milestone");
  });

  it("pays a Pro user SIX extra months for rung 10 — never a flat $29", () => {
    const form = resolveAwardForm({ plan: "pro", milestoneMonths: 6, now: NOW });
    expect(form.creditCents).toBe(2900 * 7);
    // The regression this stage exists for: the old code returned 2900 here.
    expect(form.creditCents).not.toBe(2900);
  });

  it("keeps the plain $29 award when there is no milestone", () => {
    const form = resolveAwardForm({ plan: "pro", now: NOW });
    expect(form.creditCents).toBe(2900);
    expect(form.reason).toBe("pro_credit");
    expect(form.label).not.toContain("milestone");
  });

  it("gives Free users days, milestone included", () => {
    const form = resolveAwardForm({ plan: "free", days: 44, milestoneMonths: 1, now: NOW });
    expect(form.kind).toBe("days");
    expect(form.days).toBe(44);
    expect(form.creditCents).toBe(0);
  });

  it("treats lifetime as a grant for every plan — a coupon cannot express it", () => {
    for (const plan of ["free", "pro", "nonsense"]) {
      const form = resolveAwardForm({ plan, milestoneLifetime: true, now: NOW });
      expect(form.kind).toBe("lifetime_pro");
      expect(form.creditCents).toBe(0);
      expect(form.days).toBe(0);
      expect(form.label).toBe("Lifetime Pro");
    }
  });

  it("never returns an empty label (the UI always has something to say)", () => {
    const forms = [
      resolveAwardForm({ plan: "pro", now: NOW }),
      resolveAwardForm({ plan: "pro", milestoneMonths: 6, now: NOW }),
      resolveAwardForm({ plan: "free", now: NOW }),
      resolveAwardForm({ plan: "free", milestoneLifetime: true, now: NOW }),
    ];
    for (const f of forms) expect(String(f.label || "").trim().length).toBeGreaterThan(0);
  });
});

describe("W98 settle pays the stacked milestone", () => {
  let ledger;

  beforeEach(() => {
    ledger = ledgerStub();
  });

  it("settles rung 3 for a Pro user as a $58 credit", async () => {
    const made = [];
    const stripe = {
      createReferralCreditCoupon: async (opts) => {
        made.push(opts);
        return { id: "coupon_w98" };
      },
    };
    const payout = new ReferralPayout({ counter: ledger, stripe });
    const res = await payout.settle(award({ days: 44, milestoneMonths: 1, milestone: { count: 3 }, totalAwards: 3 }), {
      plan: "pro",
    });
    expect(res.settled).toBe(true);
    expect(res.kind).toBe("credit");
    expect(res.creditCents).toBe(5800);
    expect(made[0].amountOffCents).toBe(5800);
    expect(res.notice).toContain("58.00");
  });

  it("settles rung 10 for a Pro user as $203 (7 months of value)", async () => {
    const stripe = { createReferralCreditCoupon: async () => ({ id: "c10" }) };
    const payout = new ReferralPayout({ counter: ledger, stripe });
    const res = await payout.settle(
      award({ days: 194, milestoneMonths: 6, milestone: { count: 10 }, totalAwards: 10 }),
      { plan: "pro" },
    );
    expect(res.creditCents).toBe(2900 * 7);
  });

  it("settles a Free user rung 3 in days, keeping the milestone days", async () => {
    const payout = new ReferralPayout({ counter: ledger });
    const res = await payout.settle(award({ days: 44, milestoneMonths: 1, milestone: { count: 3 }, totalAwards: 3 }), {
      plan: "free",
      daysAlreadyPaid: false,
    });
    expect(res.kind).toBe("days");
    expect(res.days).toBe(44);
    expect(ledger.calls).toEqual([44]);
  });

  it("does not double-pay Free days when the manager already granted them", async () => {
    const payout = new ReferralPayout({ counter: ledger });
    const res = await payout.settle(award({ days: 44, milestoneMonths: 1 }), { plan: "free", daysAlreadyPaid: true });
    expect(res.kind).toBe("days");
    expect(ledger.calls).toHaveLength(0);
  });

  it("awards lifetime Pro through whatever grant sink exists", async () => {
    const granted = [];
    const entitlements = {
      grantLifetimePro: async (opts) => {
        granted.push(opts);
      },
    };
    const payout = new ReferralPayout({ counter: ledger, entitlements });
    const res = await payout.settle(award({ milestoneLifetime: true, milestone: { count: 20 }, totalAwards: 20 }), {
      plan: "free",
    });
    expect(res.settled).toBe(true);
    expect(res.kind).toBe("lifetime_pro");
    expect(res.lifetimePro).toBe(true);
    expect(granted).toHaveLength(1);
    expect(res.notice.toLowerCase()).toContain("lifetime");
    expect(res.needsReconcile).toBe(false);
  });

  it("records lifetime Pro even with no grant sink — never silent, never lost", async () => {
    const payout = new ReferralPayout({ counter: ledger });
    const res = await payout.settle(award({ milestoneLifetime: true, milestone: { count: 20 }, totalAwards: 20 }), {
      plan: "free",
    });
    expect(res.settled).toBe(true);
    expect(res.kind).toBe("lifetime_pro");
    expect(res.lifetimePro).toBe(true);
    expect(res.needsReconcile).toBe(true);
    expect(res.reason).toBe("lifetime_no_grant_sink");
    expect(res.notice.trim().length).toBeGreaterThan(0);
  });

  it("survives a grant sink that throws without losing the award", async () => {
    const entitlements = {
      grantLifetimePro: async () => {
        throw new Error("entitlement store offline");
      },
    };
    const payout = new ReferralPayout({ counter: ledger, entitlements });
    const res = await payout.settle(award({ milestoneLifetime: true, totalAwards: 20 }), { plan: "pro" });
    expect(res.settled).toBe(true);
    expect(res.lifetimePro).toBe(true);
    expect(res.needsReconcile).toBe(true);
  });

  it("does not shrink a milestone to the base award when Stripe is missing", async () => {
    const payout = new ReferralPayout({ counter: ledger }); // no stripe
    const res = await payout.settle(award({ days: 194, milestoneMonths: 6, totalAwards: 10 }), {
      plan: "pro",
      daysAlreadyPaid: false,
    });
    expect(res.kind).toBe("days");
    expect(res.fallback).toBe(true);
    expect(res.needsReconcile).toBe(true);
    // Value preserved: $203 worth ≈ 14 base days + 6 months of days.
    expect(res.days).toBe(REFERRAL_BONUS_DAYS + 180);
    expect(ledger.calls).toEqual([REFERRAL_BONUS_DAYS + 180]);
    expect(res.pendingCreditCents).toBe(2900 * 7);
    expect(res.notice.toLowerCase()).toContain("credit");
  });

  it("still settles a plain award exactly as before (W92 regression)", async () => {
    const stripe = { createReferralCreditCoupon: async () => ({ id: "plain" }) };
    const payout = new ReferralPayout({ counter: ledger, stripe });
    const pro = await payout.settle(award(), { plan: "pro" });
    expect(pro.creditCents).toBe(2900);
    expect(pro.kind).toBe("credit");
    expect(pro.lifetimePro).toBe(false);
  });

  it("never settles the same award twice, milestone included", async () => {
    const payout = new ReferralPayout({ counter: ledger });
    const a = award({ days: 44, milestoneMonths: 1, totalAwards: 3 });
    const first = await payout.settle(a, { plan: "free", daysAlreadyPaid: true });
    const again = await payout.settle(a, { plan: "free", daysAlreadyPaid: true });
    expect(first.settled).toBe(true);
    expect(again.settled).toBe(false);
    expect(again.reason).toBe("already_settled");
  });

  it("always produces a readable notice, whatever the path", async () => {
    const payout = new ReferralPayout({ counter: ledger });
    const paths = [
      await payout.settle(award({ totalAwards: 1 }), { plan: "free", daysAlreadyPaid: true }),
      await payout.settle(award({ totalAwards: 2 }), { plan: "pro" }),
      await payout.settle(award({ totalAwards: 3, milestoneLifetime: true }), { plan: "free" }),
      await payout.settle({ awarded: false, reason: "yearly_cap" }),
      await payout.settle({ awarded: false, reason: "manual_review" }),
    ];
    for (const res of paths) {
      expect(typeof res.notice).toBe("string");
      expect(res.notice.trim().length).toBeGreaterThan(0);
    }
  });
});
