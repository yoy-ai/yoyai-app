import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "fs";
import path from "path";

// BillingManager requires electron (for shell.openExternal). Mock it so these
// tests stay hermetic — no real Electron, no real Stripe, no network.
vi.mock("electron", () => ({
  shell: { openExternal: vi.fn() },
}));

const catalog = require("../../account/plan-catalog.js");
const { BillingManager } = require("../../account/billing-manager.js");

const BILLING_SRC = path.join(__dirname, "../../account/billing-manager.js");

const LEGACY_PRO_MONTHLY = "price_1T8AXEPlKfMJLamLsJhmJ9QN";
const LEGACY_ULTIMATE_MONTHLY = "price_1T8AbEPlKfMJLamL6RrpQ6Ut";
const LEGACY_FAMILY_ANNUAL = "price_1T8AZuPlKfMJLamLLLg613vg";

/** Minimal account-manager stand-in — only what BillingManager actually reads. */
function makeAccount(overrides = {}) {
  return {
    isLoggedIn: false,
    client: {
      user: null,
      query: vi.fn(async () => []),
      update: vi.fn(async () => ({})),
      insert: vi.fn(async () => ({})),
    },
    profile: null,
    subscription: null,
    updateProfile: vi.fn(async () => ({})),
    loadSubscription: vi.fn(async () => ({})),
    getTier: () => "free",
    ...overrides,
  };
}

/**
 * W95 — PLAN CATALOG (Launch Bible v1.0 §2 + §9.1).
 *
 * The locked rules are $7.90/month, $79/year, Pro only, no Team/Family/Ultimate.
 * Before this catalog those numbers lived in three files with three different
 * answers ($7.90/$79 in preload-billing, $7.90/$12.90/$19.90 in pricing-inline,
 * an 8-id legacy table in billing-manager). These tests pin ONE answer and stop
 * the drift from coming back.
 */
describe("W95 locked pricing (Bible §2)", () => {
  it("pins Pro to exactly $7.90/month and $79.00/year in USD", () => {
    expect(catalog.MONTHLY_CENTS).toBe(790);
    expect(catalog.YEARLY_CENTS).toBe(7900);
    expect(catalog.CURRENCY).toBe("usd");
  });

  it("sells exactly two plans — no Team, no Family, no Ultimate", () => {
    expect(catalog.sellablePlanIds()).toEqual(["pro_monthly", "pro_yearly"]);
    expect(Object.keys(catalog.PLANS)).toHaveLength(2);

    for (const forbidden of ["team", "family", "ultimate", "enterprise"]) {
      for (const planId of Object.keys(catalog.PLANS)) {
        expect(planId).not.toContain(forbidden);
      }
      for (const plan of Object.values(catalog.PLANS)) {
        expect(String(plan.tier)).not.toContain(forbidden);
      }
    }
  });

  it("maps every sellable plan to Pro", () => {
    for (const plan of Object.values(catalog.PLANS)) {
      expect(plan.tier).toBe("pro");
    }
  });

  it("yearly saves exactly two months ($15.80, 17%)", () => {
    expect(catalog.yearlySavingsCents()).toBe(1580);
    expect(catalog.yearlySavingsPercent()).toBe(17);
  });

  it("self-checks the lock and reports clean", () => {
    const result = catalog.assertPricingLock();
    expect(result.violations).toEqual([]);
    expect(result.ok).toBe(true);
  });
});

describe("W95 Stripe price-ID interface (env vars, credentials not required)", () => {
  const saved = {};

  beforeEach(() => {
    saved.m = process.env.YOY_STRIPE_PRICE_PRO_MONTHLY;
    saved.y = process.env.YOY_STRIPE_PRICE_PRO_YEARLY;
    delete process.env.YOY_STRIPE_PRICE_PRO_MONTHLY;
    delete process.env.YOY_STRIPE_PRICE_PRO_YEARLY;
  });

  afterEach(() => {
    if (saved.m === undefined) delete process.env.YOY_STRIPE_PRICE_PRO_MONTHLY;
    else process.env.YOY_STRIPE_PRICE_PRO_MONTHLY = saved.m;
    if (saved.y === undefined) delete process.env.YOY_STRIPE_PRICE_PRO_YEARLY;
    else process.env.YOY_STRIPE_PRICE_PRO_YEARLY = saved.y;
  });

  it("returns null when the env var is absent (no invented price id)", () => {
    expect(catalog.priceIdFor("pro_monthly")).toBeNull();
    expect(catalog.priceIdFor("pro_yearly")).toBeNull();
  });

  it("reads the price id from its documented env var", () => {
    process.env.YOY_STRIPE_PRICE_PRO_MONTHLY = "price_live_monthly_29";
    process.env.YOY_STRIPE_PRICE_PRO_YEARLY = "price_live_yearly_290";

    expect(catalog.priceIdFor("pro_monthly")).toBe("price_live_monthly_29");
    expect(catalog.priceIdFor("pro_yearly")).toBe("price_live_yearly_290");
  });

  it("ignores blank / whitespace env values", () => {
    process.env.YOY_STRIPE_PRICE_PRO_MONTHLY = "   ";
    expect(catalog.priceIdFor("pro_monthly")).toBeNull();
  });

  it("resolves a plan id to the configured price id, flagged sellable", () => {
    process.env.YOY_STRIPE_PRICE_PRO_MONTHLY = "price_live_monthly_29";
    const resolved = catalog.resolvePriceId("pro_monthly");

    expect(resolved.priceId).toBe("price_live_monthly_29");
    expect(resolved.planId).toBe("pro_monthly");
    expect(resolved.sellable).toBe(true);
    expect(resolved.legacy).toBe(false);
    expect(resolved.tier).toBe("pro");
  });

  it("round-trips a configured price id back to its plan", () => {
    process.env.YOY_STRIPE_PRICE_PRO_YEARLY = "price_live_yearly_290";
    const plan = catalog.planForPriceId("price_live_yearly_290");
    expect(plan.id).toBe("pro_yearly");
    expect(plan.amountCents).toBe(7900);
  });

  it("does not treat an unconfigured plan id as a price id", () => {
    expect(catalog.resolvePriceId("price_someone_elses_stripe_id")).toBeNull();
  });
});

describe("W95 never silent (Bible §9.1)", () => {
  const savedM = process.env.YOY_STRIPE_PRICE_PRO_MONTHLY;
  const savedY = process.env.YOY_STRIPE_PRICE_PRO_YEARLY;

  beforeEach(() => {
    delete process.env.YOY_STRIPE_PRICE_PRO_MONTHLY;
    delete process.env.YOY_STRIPE_PRICE_PRO_YEARLY;
  });

  afterEach(() => {
    if (savedM !== undefined) process.env.YOY_STRIPE_PRICE_PRO_MONTHLY = savedM;
    if (savedY !== undefined) process.env.YOY_STRIPE_PRICE_PRO_YEARLY = savedY;
  });

  it("still lists both plans when Stripe is unconfigured — never an empty array", () => {
    const plans = catalog.sellablePlans();
    expect(plans).toHaveLength(2);
    expect(plans.map((p) => p.id)).toEqual(["pro_monthly", "pro_yearly"]);
  });

  it("marks unconfigured plans checkoutReady:false with a readable notice", () => {
    for (const plan of catalog.sellablePlans()) {
      expect(plan.checkoutReady).toBe(false);
      expect(plan.notice).toBe(catalog.NOT_CONFIGURED_MESSAGE);
      expect(plan.notice.length).toBeGreaterThan(20);
    }
  });

  it("never shows a $0 price to a user when unconfigured", () => {
    for (const plan of catalog.sellablePlans()) {
      expect(plan.amountCents).toBeGreaterThan(0);
      expect(plan.priceLabel).not.toMatch(/A\$0(\.00)?\//);
    }
  });

  it("explains why a plan cannot be bought, rather than returning nothing", () => {
    expect(catalog.unavailableReason("pro_monthly")).toBe(catalog.NOT_CONFIGURED_MESSAGE);
    expect(catalog.unavailableReason("team")).toBe(catalog.UNKNOWN_PLAN_MESSAGE);
  });

  it("returns null reason once the plan is actually purchasable", () => {
    process.env.YOY_STRIPE_PRICE_PRO_MONTHLY = "price_live_monthly_29";
    expect(catalog.unavailableReason("pro_monthly")).toBeNull();
  });

  it("gives every message a real sentence, not an error code", () => {
    for (const msg of [catalog.NOT_CONFIGURED_MESSAGE, catalog.UNKNOWN_PLAN_MESSAGE]) {
      expect(typeof msg).toBe("string");
      expect(msg).toMatch(/[.!]$/);
      expect(msg).not.toMatch(/undefined|null|Error:/);
    }
  });
});

describe("W95 grandfathering, not demotion", () => {
  it("honours the retired $7.90 Pro price id with full Pro access", () => {
    expect(catalog.tierForPriceId(LEGACY_PRO_MONTHLY)).toBe("pro");
  });

  it("honours retired Ultimate and Family price ids with Pro access", () => {
    expect(catalog.tierForPriceId(LEGACY_ULTIMATE_MONTHLY)).toBe("pro");
    expect(catalog.tierForPriceId(LEGACY_FAMILY_ANNUAL)).toBe("pro");
  });

  it("flags a retired price id as legacy and NOT sellable", () => {
    const resolved = catalog.resolvePriceId(LEGACY_ULTIMATE_MONTHLY);
    expect(resolved.legacy).toBe(true);
    expect(resolved.sellable).toBe(false);
    expect(resolved.planId).toBeNull();
    expect(resolved.tier).toBe("pro");
  });

  it("never resolves a retired price id to a sellable plan", () => {
    for (const legacyId of Object.keys(catalog.LEGACY_PRICE_IDS)) {
      expect(catalog.planForPriceId(legacyId)).toBeNull();
    }
  });

  it("fails safe to free for an unknown price id", () => {
    expect(catalog.tierForPriceId("price_totally_unknown")).toBe("free");
    expect(catalog.tierForPriceId(null)).toBe("free");
    expect(catalog.tierForPriceId("")).toBe("free");
    expect(catalog.tierForPriceId(undefined)).toBe("free");
  });
});

describe("W95 display formatting", () => {
  it("formats the locked prices as AUD", () => {
    expect(catalog.formatPrice(799, "aud")).toBe("A$7.99");
    expect(catalog.formatPrice(7900, "aud")).toBe("A$79");
  });

  it("shows an interval on each price label", () => {
    const [monthly, yearly] = catalog.sellablePlans();
    expect(monthly.priceLabel).toBe("$7.90/month");
    expect(yearly.priceLabel).toBe("$79/year");
  });

  it("advertises the yearly saving only on the yearly plan", () => {
    const [monthly, yearly] = catalog.sellablePlans();
    expect(monthly.savingsPercent).toBe(0);
    expect(yearly.savingsPercent).toBe(17);
  });

  it("hands back frozen plan objects so nothing can mutate the price at runtime", () => {
    const [plan] = catalog.sellablePlans();
    expect(Object.isFrozen(plan)).toBe(true);
    expect(Object.isFrozen(catalog.PLANS.pro_monthly)).toBe(true);
  });
});

describe("W95 BillingManager delegates to the catalog (no second price table)", () => {
  let savedM;
  let savedY;

  beforeEach(() => {
    savedM = process.env.YOY_STRIPE_PRICE_PRO_MONTHLY;
    savedY = process.env.YOY_STRIPE_PRICE_PRO_YEARLY;
    delete process.env.YOY_STRIPE_PRICE_PRO_MONTHLY;
    delete process.env.YOY_STRIPE_PRICE_PRO_YEARLY;
  });

  afterEach(() => {
    if (savedM === undefined) delete process.env.YOY_STRIPE_PRICE_PRO_MONTHLY;
    else process.env.YOY_STRIPE_PRICE_PRO_MONTHLY = savedM;
    if (savedY === undefined) delete process.env.YOY_STRIPE_PRICE_PRO_YEARLY;
    else process.env.YOY_STRIPE_PRICE_PRO_YEARLY = savedY;
  });

  it("maps retired price ids to Pro instead of the deleted ultimate tier", () => {
    const bm = new BillingManager(makeAccount(), "sk_test_dummy");
    expect(bm._tierFromPrice(LEGACY_PRO_MONTHLY)).toBe("pro");
    expect(bm._tierFromPrice(LEGACY_ULTIMATE_MONTHLY)).toBe("pro");
  });

  it("fails safe to free for an unknown price id", () => {
    const bm = new BillingManager(makeAccount(), "sk_test_dummy");
    expect(bm._tierFromPrice("price_made_up")).toBe("free");
  });

  it("returns both catalog plans even when the stripe_prices table is unreachable", async () => {
    const account = makeAccount({
      client: {
        user: null,
        query: vi.fn(async () => {
          throw new Error("supabase offline");
        }),
      },
    });
    const bm = new BillingManager(account, "sk_test_dummy");
    const plans = await bm.getPlans();

    expect(plans).toHaveLength(2);
    expect(plans.map((p) => p.id)).toEqual(["pro_monthly", "pro_yearly"]);
    for (const plan of plans) {
      expect(plan.notice).toBe(catalog.NOT_CONFIGURED_MESSAGE);
      expect(plan.is_active).toBe(false);
    }
  });

  it("never surfaces a retired Family/Ultimate row as purchasable", async () => {
    const account = makeAccount({
      client: {
        user: null,
        query: vi.fn(async () => [
          { id: LEGACY_FAMILY_ANNUAL, nickname: "Ultimate Family Annual", amount: 19900, is_active: true },
          { id: LEGACY_ULTIMATE_MONTHLY, nickname: "Ultimate Monthly", amount: 1290, is_active: true },
        ]),
      },
    });
    const bm = new BillingManager(account, "sk_test_dummy");
    const plans = await bm.getPlans();

    expect(plans).toHaveLength(2);
    const ids = plans.map((p) => p.id);
    expect(ids).not.toContain(LEGACY_FAMILY_ANNUAL);
    expect(ids).not.toContain(LEGACY_ULTIMATE_MONTHLY);
    for (const plan of plans) {
      expect(plan.amountCents).toBe(plan.id === "pro_monthly" ? 790 : 7900);
    }
  });

  it("uses the locked amount even if the DB row disagrees", async () => {
    process.env.YOY_STRIPE_PRICE_PRO_MONTHLY = "price_live_monthly_29";
    const account = makeAccount({
      client: {
        user: null,
        query: vi.fn(async () => [
          { id: "price_live_monthly_29", nickname: "Pro Monthly", amount: 790, is_active: true },
        ]),
      },
    });
    const bm = new BillingManager(account, "sk_test_dummy");
    const [monthly] = await bm.getPlans();

    expect(monthly.amountCents).toBe(790);
    expect(monthly.amount).toBe(7.9);
    expect(monthly.checkoutReady).toBe(true);
    expect(monthly.source).toBe("stripe_prices");
  });

  it("refuses an unknown plan with a readable sentence, not a broken checkout", async () => {
    const bm = new BillingManager(makeAccount(), "sk_test_dummy");
    await expect(bm.startCheckout("price_made_up")).rejects.toThrow(catalog.UNKNOWN_PLAN_MESSAGE);
  });

  it("refuses checkout for a real plan whose Stripe price is unconfigured", async () => {
    const bm = new BillingManager(makeAccount(), "sk_test_dummy");
    await expect(bm.startCheckout("pro_monthly")).rejects.toThrow(catalog.NOT_CONFIGURED_MESSAGE);
  });
});

describe("W95 no-drift guard", () => {
  it("billing-manager contains no hard-coded Stripe price ids", () => {
    const src = fs.readFileSync(BILLING_SRC, "utf8");
    expect(src).not.toMatch(/price_1T8[A-Za-z0-9]+/);
  });

  it("billing-manager delegates tier mapping to the catalog", () => {
    const src = fs.readFileSync(BILLING_SRC, "utf8");
    expect(src).toMatch(/require\(["']\.\/plan-catalog["']\)/);
    expect(src).toMatch(/tierForPriceId/);
  });

  it("billing-manager no longer names the retired tiers as live plans", () => {
    const src = fs.readFileSync(BILLING_SRC, "utf8");
    expect(src).not.toMatch(/"ultimate"\s*:/);
    expect(src).not.toMatch(/"pro_family"\s*:/);
  });
});
