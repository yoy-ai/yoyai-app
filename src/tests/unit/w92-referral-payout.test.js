"use strict";

/**
 * W92 — plan-aware referral payout (Launch Bible §6 / §12)
 *
 * Before W92 the award was plan-blind: everyone got +14 days, so a Pro user was
 * paid in a currency they could not spend. Bible §6 says Pro awards are a $29
 * credit via a ONE-OFF Stripe coupon, and §12 forbids touching subscription
 * logic. These tests lock that split and the never-silent doctrine.
 */

import { describe, it, expect, beforeEach } from "vitest";

const {
  ReferralPayout,
  resolveAwardForm,
  describeBlocked,
  normalisePlan,
  pickCreditCents,
  REFERRAL_BONUS_DAYS,
} = require("../../account/referral-payout.js");
const { StripeManager } = require("../../account/stripe-manager.js");
const { EntitlementGate } = require("../../account/entitlement-gate.js");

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

function counterStub() {
  const calls = [];
  return {
    calls,
    beginOrContinue() {
      return { allowed: true, metered: false };
    },
    addBonusDays(days) {
      calls.push(days);
      return calls.reduce((a, b) => a + b, 0);
    },
    getStatus() {
      return { unlimited: true };
    },
  };
}

const AWARD = Object.freeze({
  awarded: true,
  days: 14,
  friendCode: "AB3D4F",
  totalAwards: 1,
});

// ─────────────────────────────────────────────── resolveAwardForm (pure)

describe("W92 resolveAwardForm — the right currency of reward", () => {
  const NOW = Date.parse("2026-10-20T06:00:00.000Z");

  it("pays a Pro referrer a $29 credit, never days", () => {
    const form = resolveAwardForm({ plan: "pro", now: NOW });
    expect(form.kind).toBe("credit");
    expect(form.creditCents).toBe(2900); // Bible §2: $29/month
    expect(form.days).toBe(0);
    expect(form.reason).toBe("pro_credit");
    expect(form.label).toContain("29.00");
  });

  it("pays a Free referrer inside the honeymoon +14 days", () => {
    const form = resolveAwardForm({
      plan: "free",
      now: NOW,
      trialEndsAt: NOW + 5 * 86400000,
    });
    expect(form.kind).toBe("days");
    expect(form.days).toBe(REFERRAL_BONUS_DAYS);
    expect(form.reason).toBe("free_honeymoon");
  });

  it("pays a Free referrer past the honeymoon +14 days unlimited", () => {
    const form = resolveAwardForm({
      plan: "free",
      now: NOW,
      trialEndsAt: NOW - 30 * 86400000,
    });
    expect(form.kind).toBe("days");
    expect(form.days).toBe(14);
    expect(form.reason).toBe("free_past_honeymoon");
  });

  it("treats an unknown or blank plan as free (never blocks a reward)", () => {
    expect(normalisePlan(undefined)).toBe("free");
    expect(normalisePlan("PRO")).toBe("pro");
    expect(normalisePlan("team")).toBe("free"); // Team is not built (§2)
    expect(resolveAwardForm({ plan: "nonsense", now: NOW }).kind).toBe("days");
  });

  it("carries milestone days through instead of flattening them to 14", () => {
    const form = resolveAwardForm({ plan: "free", now: NOW, days: 44 });
    expect(form.days).toBe(44);
  });

  it("honours the env-var credit interface with the $29 default", () => {
    const saved = process.env.YOY_REFERRAL_CREDIT_CENTS;
    try {
      delete process.env.YOY_REFERRAL_CREDIT_CENTS;
      expect(pickCreditCents()).toBe(2900);
      process.env.YOY_REFERRAL_CREDIT_CENTS = "5000";
      expect(pickCreditCents()).toBe(5000);
      expect(resolveAwardForm({ plan: "pro", now: NOW }).creditCents).toBe(5000);
    } finally {
      if (saved === undefined) delete process.env.YOY_REFERRAL_CREDIT_CENTS;
      else process.env.YOY_REFERRAL_CREDIT_CENTS = saved;
    }
  });
});

// ──────────────────────────────────────────────── ReferralPayout.settle

describe("W92 ReferralPayout.settle — paying the right thing", () => {
  let ledger;

  beforeEach(() => {
    ledger = ledgerStub();
  });

  it("refuses to settle an unpaid award and still speaks (never silent)", async () => {
    const payout = new ReferralPayout({ counter: ledger });
    const res = await payout.settle({ awarded: false, reason: "yearly_cap" });
    expect(res.settled).toBe(false);
    expect(res.reason).toBe("yearly_cap");
    expect(res.notice.length).toBeGreaterThan(20);
    expect(ledger.calls).toHaveLength(0);
  });

  it("adds days for a Free referrer when nobody else paid them", async () => {
    const payout = new ReferralPayout({ counter: ledger });
    const res = await payout.settle(AWARD, { plan: "free", daysAlreadyPaid: false });
    expect(res.settled).toBe(true);
    expect(res.kind).toBe("days");
    expect(res.days).toBe(14);
    expect(ledger.calls).toEqual([14]);
  });

  it("does not double-pay days when the onBonus hook already did", async () => {
    const payout = new ReferralPayout({ counter: ledger });
    const res = await payout.settle(AWARD, { plan: "free", daysAlreadyPaid: true });
    expect(res.settled).toBe(true);
    expect(res.kind).toBe("days");
    expect(ledger.calls).toHaveLength(0);
  });

  it("credits a Pro referrer's balance and adds no days", async () => {
    const credited = [];
    const stripe = {
      creditCustomerBalance: async (opts) => {
        credited.push(opts);
        return { id: "txn_1" };
      },
    };
    const payout = new ReferralPayout({ counter: ledger, stripe });
    const res = await payout.settle(AWARD, { plan: "pro", customerId: "cus_123" });
    expect(res.settled).toBe(true);
    expect(res.kind).toBe("credit");
    expect(res.creditCents).toBe(2900);
    expect(credited).toHaveLength(1);
    expect(credited[0].amountCents).toBe(2900);
    expect(credited[0].customerId).toBe("cus_123");
    expect(ledger.calls).toHaveLength(0); // Pro must not be paid in days
  });

  it("falls back to a one-off coupon when there is no customer id", async () => {
    const made = [];
    const stripe = {
      createReferralCreditCoupon: async (opts) => {
        made.push(opts);
        return { id: "coupon_abc" };
      },
    };
    const payout = new ReferralPayout({ counter: ledger, stripe });
    const res = await payout.settle(AWARD, { plan: "pro" });
    expect(res.kind).toBe("credit");
    expect(res.couponId).toBe("coupon_abc");
    expect(made[0].amountOffCents).toBe(2900);
    expect(ledger.calls).toHaveLength(0);
  });

  it("never loses a Pro reward when Stripe is missing — grants days, flags reconcile", async () => {
    const payout = new ReferralPayout({ counter: ledger }); // no stripe
    const res = await payout.settle(AWARD, { plan: "pro", daysAlreadyPaid: false });
    expect(res.settled).toBe(true);
    expect(res.fallback).toBe(true);
    expect(res.needsReconcile).toBe(true);
    expect(res.kind).toBe("days");
    expect(ledger.calls).toEqual([14]);
    expect(res.notice.toLowerCase()).toContain("credit");
  });

  it("survives a Stripe that throws, and still pays something", async () => {
    const stripe = {
      creditCustomerBalance: async () => {
        throw new Error("stripe 500");
      },
    };
    const payout = new ReferralPayout({ counter: ledger, stripe });
    const res = await payout.settle(AWARD, { plan: "pro", customerId: "cus_1", daysAlreadyPaid: false });
    expect(res.settled).toBe(true);
    expect(res.fallback).toBe(true);
    expect(ledger.calls).toEqual([14]);
  });

  it("settles the same award only once", async () => {
    const payout = new ReferralPayout({ counter: ledger });
    const first = await payout.settle(AWARD, { plan: "free" });
    const again = await payout.settle(AWARD, { plan: "free" });
    expect(first.settled).toBe(true);
    expect(again.settled).toBe(false);
    expect(again.reason).toBe("already_settled");
    expect(ledger.calls).toHaveLength(1);
  });

  it("quotes the reward for the UI without side effects", () => {
    const payout = new ReferralPayout({ counter: ledger });
    expect(payout.quote({ plan: "pro" }).kind).toBe("credit");
    expect(payout.quote({ plan: "free" }).kind).toBe("days");
    expect(ledger.calls).toHaveLength(0);
  });

  it("maps milestone counts to Pro months (Bible §6)", () => {
    expect(ReferralPayout.milestoneMonths(3).months).toBe(1);
    expect(ReferralPayout.milestoneMonths(10).months).toBe(6);
    expect(ReferralPayout.milestoneMonths(20).label).toBe("Lifetime Pro");
    expect(ReferralPayout.milestoneMonths(1).months).toBe(0);
  });
});

// ───────────────────────────────────────────────────── never-silent copy

describe("W92 describeBlocked — the wall must always speak", () => {
  const reasons = [
    "yearly_cap",
    "manual_review",
    "same_machine",
    "self_referral",
    "already_awarded",
    "not_awarded",
    "something_new",
  ];

  it("returns real guidance for every refusal reason", () => {
    for (const reason of reasons) {
      const text = describeBlocked({ reason });
      expect(typeof text).toBe("string");
      expect(text.length).toBeGreaterThan(20);
    }
  });

  it("never returns an empty string for a missing completion", () => {
    expect(describeBlocked().length).toBeGreaterThan(20);
    expect(describeBlocked(null).length).toBeGreaterThan(20);
  });
});

// ──────────────────────────────────────────────── Stripe credit (Bible §6)

describe("W92 StripeManager — one-off credit, subscription untouched", () => {
  function spyStripe() {
    const calls = [];
    const sm = new StripeManager("sk_test_fake");
    sm._request = async (endpoint, method, params) => {
      calls.push({ endpoint, method, params });
      return { id: "made_1" };
    };
    return { sm, calls };
  }

  it("creates a duration:once coupon for $29 USD by default", async () => {
    const { sm, calls } = spyStripe();
    await sm.createReferralCreditCoupon();
    expect(calls[0].endpoint).toBe("/coupons");
    expect(calls[0].method).toBe("POST");
    expect(calls[0].params.amount_off).toBe(2900);
    expect(calls[0].params.duration).toBe("once");
    expect(calls[0].params.currency).toBe("usd");
  });

  it("credits the customer balance with a NEGATIVE amount", async () => {
    const { sm, calls } = spyStripe();
    await sm.creditCustomerBalance({ customerId: "cus_9", amountCents: 2900 });
    expect(calls[0].endpoint).toBe("/customers/cus_9/balance_transactions");
    expect(calls[0].params.amount).toBe(-2900);
    expect(calls[0].params.currency).toBe("usd");
  });

  it("refuses a credit with no customer id", async () => {
    const { sm } = spyStripe();
    await expect(sm.creditCustomerBalance({})).rejects.toThrow(/customerId/);
    await expect(sm.creditCustomerBalance({ customerId: "cus_1", amountCents: 0 })).rejects.toThrow(/amountCents/);
  });

  it("uppercases a promotion code and never invents one", async () => {
    const { sm, calls } = spyStripe();
    await sm.createPromotionCode("coupon_1", { code: "yoy14days" });
    expect(calls[0].endpoint).toBe("/promotion_codes");
    expect(calls[0].params.code).toBe("YOY14DAYS");

    const second = spyStripe();
    await second.sm.createPromotionCode("coupon_1", {});
    expect(second.calls[0].params.code).toBeUndefined();
  });
});

// ─────────────────────────────────────────────────── gate integration

describe("W92 EntitlementGate — settlement wired to the counter", () => {
  function gateWith(plan, stripe) {
    const counter = counterStub();
    const gate = new EntitlementGate({
      counter,
      accountManager: { getTier: () => plan },
      stripe: stripe || null,
      clock: () => Date.parse("2026-10-20T06:00:00.000Z"),
    });
    return { gate, counter };
  }

  it("settles a Pro award as credit and pays no days", async () => {
    const credited = [];
    const { gate, counter } = gateWith("pro", {
      creditCustomerBalance: async (o) => {
        credited.push(o);
        return { id: "txn" };
      },
    });
    const res = await gate.settleReferralAward(AWARD, { customerId: "cus_7" });
    expect(res.kind).toBe("credit");
    expect(res.creditCents).toBe(2900);
    expect(credited).toHaveLength(1);
    expect(counter.calls).toHaveLength(0);
  });

  it("settles a Free award as days without double-paying", async () => {
    const { gate, counter } = gateWith("free");
    const res = await gate.settleReferralAward(AWARD);
    expect(res.kind).toBe("days");
    expect(res.days).toBe(14);
    // onBonus already paid these days at award time
    expect(counter.calls).toHaveLength(0);
  });

  it("quotes the reward for the UI from the real plan", () => {
    expect(gateWith("pro").gate.quoteReferralAward().kind).toBe("credit");
    expect(gateWith("free").gate.quoteReferralAward().kind).toBe("days");
  });

  it("survives a broken account manager and still quotes something", () => {
    const gate = new EntitlementGate({
      counter: counterStub(),
      accountManager: {
        getTier: () => {
          throw new Error("boom");
        },
      },
    });
    const form = gate.quoteReferralAward();
    expect(form.kind).toBe("days");
    expect(form.days).toBe(14);
  });

  it("returns an honest notice instead of throwing when settlement blows up", async () => {
    const gate = new EntitlementGate({ counter: counterStub() });
    gate._getPayout = () => ({
      settle: () => {
        throw new Error("payout exploded");
      },
    });
    const res = await gate.settleReferralAward(AWARD);
    expect(res.settled).toBe(false);
    expect(res.notice.length).toBeGreaterThan(10);
  });
});
