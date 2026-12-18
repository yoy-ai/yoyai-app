import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "fs";
import path from "path";
import { shell } from "electron";

// BillingManager requires electron (shell.openExternal). Mock it so this suite is
// hermetic — no real Electron, no real Stripe, no network, no browser tab.
vi.mock("electron", () => ({
  shell: { openExternal: vi.fn() },
}));

const catalog = require("../../account/plan-catalog.js");
const { BillingManager } = require("../../account/billing-manager.js");

const BILLING_SRC = path.join(__dirname, "../../account/billing-manager.js");
const CATALOG_SRC = path.join(__dirname, "../../account/plan-catalog.js");

const LEGACY_IDS = Object.keys(catalog.LEGACY_PRICE_IDS);
const LEGACY_PRO_MONTHLY = "price_1T8AXEPlKfMJLamLsJhmJ9QN"; // old $7.90 Pro
const LEGACY_ULTIMATE_ANNUAL = "price_1T8AddPlKfMJLamLbP42ZNXe";
const LEGACY_FAMILY_MONTHLY = "price_1T8AZ9PlKfMJLamLhtNKGZVV";

const MONTHLY_PRICE = "price_test_w110_monthly";
const YEARLY_PRICE = "price_test_w110_yearly";

/** Minimal account-manager stand-in — only what BillingManager actually reads. */
function makeAccount() {
  return {
    isLoggedIn: false,
    client: { user: null },
    profile: null,
    updateProfile: vi.fn(async () => ({})),
  };
}

/** A BillingManager whose Stripe layer is a spy and whose customer already exists. */
function makeBilling() {
  const bm = new BillingManager(makeAccount(), "sk_test_w110");
  bm.customerId = "cus_test_w110";
  bm.stripe = {
    createCheckoutSession: vi.fn(async () => ({
      id: "cs_test_w110",
      url: "https://checkout.stripe.com/c/pay/cs_test_w110",
    })),
  };
  return bm;
}

const STRIPE_ENV = {
  YOY_STRIPE_PRICE_PRO_MONTHLY: MONTHLY_PRICE,
  YOY_STRIPE_PRICE_PRO_YEARLY: YEARLY_PRICE,
};

// Refusal reached neither Stripe nor the browser. `shell` is the ESM-mocked fn;
// billing-manager captures `undefined` under plain Node, so the openExternal arm
// is belt-and-braces, not the primary proof.
function expectNothingOpened(bm) {
  expect(bm.stripe.createCheckoutSession).not.toHaveBeenCalled();
  if (shell) expect(shell.openExternal).not.toHaveBeenCalled();
}

// Retired-price contract: refused, and it said why.
function expectRefusedAsLegacy(priceId, env) {
  const decision = catalog.checkoutDecision(priceId, env);
  expect(decision.allowed, `${priceId} must not be sellable`).toBe(false);
  expect(decision.reason).toBe("legacy");
  return decision;
}

/**
 * W110 — RETIRED PLANS CANNOT BE SOLD (Launch Bible §2 + §9.1).
 *
 * What was broken: billing-manager.startCheckout() still let a RETIRED price id
 * through — the old $7.90 Pro, plus the retired Ultimate and Family plans —
 * unless the operator happened to set YOY_STRIPE_BLOCK_LEGACY_CHECKOUT=1. The
 * DEFAULT behaviour sold plans the Bible retired, at prices the Bible forbids
 * ("Pro = $7.90/month or $79/year. No Team tier.").
 *
 * Its own TODO gated removal on "once renderer/pricing-inline.js reads
 * plan-catalog" — which is now true (pricing-inline.js renders from
 * billing-get-plans with zero price literals). So the hatch is gone and the
 * catalog is the only voice.
 *
 * Two invariants this suite protects:
 *   1. GRANDFATHERING STILL WORKS — existing legacy subscribers keep Pro access
 *      (tierForPriceId maps them to "pro"). We stopped SELLING, not honouring.
 *   2. REFUSALS ALWAYS SPEAK — every blocked checkout throws a sentence naming
 *      the real offer, never a silent no-op (Bible §9.1).
 */
describe("W110 — the catalog is the only voice on what is for sale", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...savedEnv };
    delete process.env.YOY_STRIPE_PRICE_PRO_MONTHLY;
    delete process.env.YOY_STRIPE_PRICE_PRO_YEARLY;
    delete process.env.YOY_STRIPE_BLOCK_LEGACY_CHECKOUT;
  });

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  describe("checkoutDecision() refuses every retired price id", () => {
    it("blocks all 8 legacy price IDs with reason 'legacy'", () => {
      expect(LEGACY_IDS.length).toBeGreaterThanOrEqual(8);

      for (const priceId of LEGACY_IDS) {
        const decision = expectRefusedAsLegacy(priceId);
        expect(decision.resolved.legacy).toBe(true);
        expect(decision.resolved.sellable).toBe(false);
        expect(typeof decision.message).toBe("string");
      }
    });

    it("refuses the retired $7.90 Pro even with a fully configured Stripe env", () => {
      const decision = expectRefusedAsLegacy(LEGACY_PRO_MONTHLY, STRIPE_ENV);
      expect(decision.message).toBe(catalog.LEGACY_CHECKOUT_MESSAGE);
    });

    it("refuses retired Ultimate and Family price IDs", () => {
      for (const priceId of [LEGACY_ULTIMATE_ANNUAL, LEGACY_FAMILY_MONTHLY]) {
        expectRefusedAsLegacy(priceId);
      }
    });
  });

  describe("refusals never go silent (Bible §9.1)", () => {
    it("names the real offer — $7.90/month and $79/year — not the retired price", () => {
      const message = catalog.LEGACY_CHECKOUT_MESSAGE;

      expect(message).toMatch(/\$7\.90\/month/);
      expect(message).toMatch(/\$79\/year/);
      expect(message).toMatch(/retired|no longer for sale/i);
      // Must not tempt anyone toward a price we no longer sell.
      expect(message).not.toMatch(/7\.99/);
      // Must reassure existing subscribers rather than imply a demotion.
      expect(message).toMatch(/keep your access/i);
      // Nothing was charged — say so.
      expect(message).toMatch(/nothing was charged/i);
    });

    it("builds the message from catalog amounts, so it cannot drift from the price", () => {
      const message = catalog.LEGACY_CHECKOUT_MESSAGE;
      expect(message).toContain(catalog.formatPrice(catalog.MONTHLY_CENTS, catalog.CURRENCY));
      expect(message).toContain(catalog.formatPrice(catalog.YEARLY_CENTS, catalog.CURRENCY));
    });

    it("gives garbage and unconfigured plans an actionable sentence too", () => {
      const garbage = catalog.checkoutDecision("price_does_not_exist_w110");
      expect(garbage.allowed).toBe(false);
      expect(garbage.reason).toBe("unknown_plan");
      expect(garbage.message).toBe(catalog.UNKNOWN_PLAN_MESSAGE);

      const unconfigured = catalog.checkoutDecision("pro_monthly", {});
      expect(unconfigured.allowed).toBe(false);
      expect(unconfigured.reason).toBe("not_configured");
      expect(unconfigured.message).toMatch(/free plan keeps working|isn't switched on/i);
    });
  });

  describe("the two real plans are still sellable", () => {
    it("allows pro_monthly and pro_yearly when Stripe is configured", () => {
      const monthly = catalog.checkoutDecision("pro_monthly", STRIPE_ENV);
      expect(monthly.allowed).toBe(true);
      expect(monthly.reason).toBeNull();
      expect(monthly.message).toBeNull();
      expect(monthly.resolved.priceId).toBe(MONTHLY_PRICE);
      expect(monthly.resolved.plan.amountCents).toBe(790);

      const yearly = catalog.checkoutDecision("pro_yearly", STRIPE_ENV);
      expect(yearly.allowed).toBe(true);
      expect(yearly.resolved.plan.amountCents).toBe(7900);

      // A raw, currently-sellable price id is accepted too.
      expect(catalog.checkoutDecision(MONTHLY_PRICE, STRIPE_ENV).allowed).toBe(true);
    });
  });

  describe("grandfathering is untouched — we stopped selling, not honouring", () => {
    it("still maps every retired price id to Pro access", () => {
      for (const priceId of LEGACY_IDS) {
        expect(catalog.tierForPriceId(priceId)).toBe("pro");
      }
    });

    it("keeps legacy info available for display, marked not sellable", () => {
      const info = catalog.legacyPriceInfo(LEGACY_PRO_MONTHLY);
      expect(info.legacy).toBe(true);
      expect(info.sellable).toBe(false);
      expect(info.label).toMatch(/legacy|retired/i);
    });
  });

  describe("BillingManager can no longer open a retired checkout", () => {
    it("throws the spoken message and never touches Stripe or the browser", async () => {
      const bm = makeBilling();

      await expect(bm.startCheckout(LEGACY_PRO_MONTHLY)).rejects.toThrow(/retired|no longer for sale/i);

      expectNothingOpened(bm);
    });

    it.each(["0", "1", "true", ""])("ignores YOY_STRIPE_BLOCK_LEGACY_CHECKOUT=%s — the hatch is gone", async (flag) => {
      process.env.YOY_STRIPE_BLOCK_LEGACY_CHECKOUT = flag;
      const bm = makeBilling();

      await expect(bm.startCheckout(LEGACY_ULTIMATE_ANNUAL)).rejects.toThrow();
      expectNothingOpened(bm);
    });

    it("still opens a real checkout for a live plan", async () => {
      process.env.YOY_STRIPE_PRICE_PRO_MONTHLY = MONTHLY_PRICE;
      const bm = makeBilling();

      // NOTE: under plain Node `require("electron")` resolves to the electron
      // binary path STRING, so billing-manager's captured `shell` is undefined
      // and only the final browser-open throws. The gate this test protects is
      // the Stripe call, so tolerate exactly that error and nothing else.
      let result;
      try {
        result = await bm.startCheckout("pro_monthly");
      } catch (err) {
        if (!/openExternal/.test(String(err))) throw err;
      }

      // The important part: a LIVE plan reaches Stripe with the live price.
      expect(bm.stripe.createCheckoutSession).toHaveBeenCalledTimes(1);
      expect(bm.stripe.createCheckoutSession.mock.calls[0][1]).toBe(MONTHLY_PRICE);

      if (result) {
        expect(result.planId).toBe("pro_monthly");
        expect(result.amountCents).toBe(790);
      }
    });
  });

  describe("source guards — the escape hatch cannot quietly return", () => {
    it("billing-manager delegates to checkoutDecision and holds no flag gate", () => {
      const src = fs.readFileSync(BILLING_SRC, "utf8");

      expect(src).toContain("planCatalog.checkoutDecision(");
      expect(src).not.toMatch(/blockLegacy/);
      expect(src).not.toMatch(/TODO\(stripe\): once renderer\/pricing-inline\.js/);
      // No price may live in billing-manager (Bible §2 — catalog only).
      expect(src).not.toMatch(/2900|29000|\$29|\$290/);
    });

    it("plan-catalog exposes exactly one decision function with the locked reasons", () => {
      const src = fs.readFileSync(CATALOG_SRC, "utf8");

      expect(typeof catalog.checkoutDecision).toBe("function");
      expect(catalog.LEGACY_CHECKOUT_MESSAGE).toBeTruthy();
      for (const reason of ["legacy", "unknown_plan", "not_configured"]) {
        expect(src).toContain(reason);
      }
      // The catalog stays pure: no electron, no network, no fs.
      expect(src).not.toMatch(/require\(["']electron["']\)/);
      expect(src).not.toMatch(/require\(["']https?["']\)/);
    });

    it("decisions are frozen so a caller cannot flip allowed:false to true", () => {
      const decision = catalog.checkoutDecision(LEGACY_PRO_MONTHLY);
      expect(Object.isFrozen(decision)).toBe(true);
      expect(() => {
        "use strict";
        decision.allowed = true;
      }).toThrow();
    });
  });
});
