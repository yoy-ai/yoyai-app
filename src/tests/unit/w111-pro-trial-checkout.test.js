/**
 * W111 — Pro trial checkout: one month free, card up front, cancel any time.
 *
 * Boss-locked terms (verbatim):
 *   「Pro 有一個月 free，跟住就攞佢哋 credit card 去做」
 *   「嗰個月隨時可以 free cancellation，唔會有 charge，係 cooling off period」
 *   「過咗個月仲用嘅…個 subscription 先開始」
 *
 * Before this stage createCheckoutSession was a bare subscription checkout:
 * zero trial_period_days, zero payment_method_collection, repo-wide. So a Pro
 * signup would have charged $29 immediately — the opposite of the locked terms.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const REPO = process.cwd();
const { StripeManager } = require(REPO + "/src/account/stripe-manager.js");

function makeManager() {
  const sm = new StripeManager("sk_test_fake");
  const seen = { params: null };
  sm._request = vi.fn(async (endpoint, method, params) => {
    seen.params = params;
    return { id: "cs_test", url: "https://checkout.stripe.test/x" };
  });
  const flat = () => sm._flattenParams(seen.params);
  return { sm, seen, flat };
}

describe("W111 — Pro trial checkout", () => {
  let ctx;
  beforeEach(() => {
    ctx = makeManager();
  });

  it("applies the one free month via subscription_data[trial_period_days]", async () => {
    await ctx.sm.createCheckoutSession("cus_1", "price_x", "su", "ca", { trialDays: 30 });
    expect(ctx.flat()["subscription_data[trial_period_days]"]).toBe("30");
  });

  it("requires a card up front (payment_method_collection=always)", async () => {
    await ctx.sm.createCheckoutSession("cus_1", "price_x", "su", "ca", { trialDays: 30 });
    expect(ctx.flat()["payment_method_collection"]).toBe("always");
  });

  it("still builds a valid subscription session in trial mode", async () => {
    await ctx.sm.createCheckoutSession("cus_1", "price_x", "su", "ca", { trialDays: 30 });
    const f = ctx.flat();
    expect(f["mode"]).toBe("subscription");
    expect(f["customer"]).toBe("cus_1");
    expect(f["line_items[0][price]"]).toBe("price_x");
    expect(f["success_url"]).toBe("su");
    expect(f["cancel_url"]).toBe("ca");
  });

  it("omits the trial entirely when trialDays is not supplied (repeat buyer)", async () => {
    await ctx.sm.createCheckoutSession("cus_1", "price_x", "su", "ca");
    const f = ctx.flat();
    expect(f["subscription_data[trial_period_days]"]).toBeUndefined();
    expect(f["payment_method_collection"]).toBeUndefined();
    expect(f["mode"]).toBe("subscription");
  });

  it("treats 0 and negative trialDays as 'no trial'", async () => {
    for (const bad of [0, -1, -30]) {
      const c = makeManager();
      await c.sm.createCheckoutSession("cus_1", "price_x", "su", "ca", { trialDays: bad });
      expect(c.flat()["subscription_data[trial_period_days]"]).toBeUndefined();
      expect(c.flat()["payment_method_collection"]).toBeUndefined();
    }
  });

  it("coerces a numeric string so ops can pass env values", async () => {
    await ctx.sm.createCheckoutSession("cus_1", "price_x", "su", "ca", { trialDays: "30" });
    expect(ctx.flat()["subscription_data[trial_period_days]"]).toBe("30");
  });

  it("never sends a fractional trial period", async () => {
    await ctx.sm.createCheckoutSession("cus_1", "price_x", "su", "ca", { trialDays: 30.9 });
    expect(ctx.flat()["subscription_data[trial_period_days]"]).toBe("30");
  });

  it("does not let a cancelled-any-time promise leak into the session", async () => {
    // Cancelling during the trial is Stripe-native (subscription ends, no
    // invoice is paid). We must NOT pre-set cancel_at_period_end, which would
    // cancel the subscription the moment the trial ends — the opposite intent.
    await ctx.sm.createCheckoutSession("cus_1", "price_x", "su", "ca", { trialDays: 30 });
    expect(ctx.flat()["cancel_at_period_end"]).toBeUndefined();
    expect(ctx.flat()["subscription_data[cancel_at_period_end]"]).toBeUndefined();
  });

  it("keeps promotion codes usable alongside the trial", async () => {
    await ctx.sm.createCheckoutSession("cus_1", "price_x", "su", "ca", { trialDays: 30 });
    expect(ctx.flat()["allow_promotion_codes"]).toBe("true");
  });
});

describe("W111 — BillingManager resolves and forwards the Pro trial", () => {
  it("resolves the term itself and forwards it (W156: no caller passes trialDays)", async () => {
    const src = require("fs").readFileSync(REPO + "/src/account/billing-manager.js", "utf8");
    expect(src).toContain("async startCheckout(planOrPriceId, opts = {})");
    expect(src).toContain("await this._resolvePromoTrialDays()");
    expect(src).toContain("trialDays > 0 ? { trialDays } : {}");
    // This spot used to assert `opts && opts.trialDays ? {trialDays} : {}` —
    // i.e. "forward nothing when the caller says nothing". No production caller
    // ever said anything (renderer -> IPC -> here), so the promised free month
    // was never applied and every real checkout charged on day one. The old
    // assertion pinned the bug, so it is replaced, not relaxed.
    expect(src).not.toContain("opts && opts.trialDays ? { trialDays: opts.trialDays } : {}");
  });

  it("takes eligibility from Stripe and invents no local trial length", async () => {
    const billing = require("fs").readFileSync(REPO + "/src/account/billing-manager.js", "utf8");
    const stripe = require("fs").readFileSync(REPO + "/src/account/stripe-manager.js", "utf8");
    // Eligibility is Stripe's answer (has this customer ever subscribed?), not a
    // local "used" flag that a reinstall would wipe.
    expect(billing).toMatch(/_resolvePromoTrialDays/);
    expect(billing).toMatch(/listSubscriptions/);
    expect(billing).toMatch(/PROMO_TRIAL_DAYS/);
    // No trial length literal in the checkout path — 30 lives in entitlements only.
    expect(billing).not.toMatch(/trialDays\s*[:=]\s*30/);
    expect(stripe).not.toMatch(/trial_period_days["'\]]?\s*[:=]\s*30/);
  });
});
