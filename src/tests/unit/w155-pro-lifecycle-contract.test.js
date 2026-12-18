/**
 * W155 — PRO SUBSCRIPTION LIFECYCLE CONTRACT
 *
 * Boss ruling (21 Oct 2026), verbatim:
 *   "申請嘅時候應該已經要擺 credit card … 頭一個月免費唔扣錢 … 如果佢冇 cancel
 *    呢，我哋就會開始 subscription 就 auto payment，每個月就每個月 auto payment，
 *    每個年就每年 auto payment … 佢哋可以隨時關咗個 subscription。"
 *
 * WHY THIS TEST EXISTS
 * ────────────────────
 * The lifecycle is six steps in a fixed order, enforced entirely by Stripe
 * parameters — there is no local trial clock, no local renewal, no local
 * charge. That makes the whole thing invisible to code review: a single
 * stray `cancel_at_period_end` added to checkout looks harmless and silently
 * turns "free month then auto-renew" into "free month then auto-cancel".
 *
 *   → the user is never billed, never becomes a customer, and nothing errors.
 *
 * That is the most expensive possible bug in this product, so it gets a
 * permanent guard rather than a code comment.
 *
 * WHAT IS PINNED
 *   L1  card is captured at checkout            payment_method_collection=always
 *   L2  month one is free ($0)                  trial_period_days = PROMO_TRIAL_DAYS
 *   L3  AUTO-RENEW: checkout NEVER cancels      no cancel_at_period_end
 *   L4  cancel-any-time is a real endpoint      cancelSubscription → true
 *   L5  resume undoes it                        resumeSubscription → false
 *   L6  no valid subscription ⇒ Free            pro-heartbeat downgrade
 *   L7  cancel path is wired main-side         IPC + preload + manager (no in-app entry: no paid plan)
 *   L8  downgrade needs PROOF not doubt         consecutive-check threshold
 */

import { describe, it, expect, beforeEach } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import path from "path";

const require = createRequire(import.meta.url);
const { StripeManager } = require("../../account/stripe-manager.js");
const ent = require("../../account/entitlements.js");

const ROOT = path.resolve(__dirname, "../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

// ── harness ─────────────────────────────────────────────────────────────────

let stripe;
let calls;

beforeEach(() => {
  stripe = new StripeManager("sk_test_guard");
  calls = [];
  // Replace the network edge, not the logic under test.
  stripe._request = async (endpoint, method = "GET", params = {}) => {
    calls.push({ endpoint, method, params });
    return { id: "stub_" + calls.length, ok: true };
  };
});

const lastParams = () => calls[calls.length - 1].params;

// ── L1 / L2 — card up front, month one free ─────────────────────────────────

describe("W155 L1/L2 — card is captured at checkout, month one costs $0", () => {
  it("requires a card up front (payment_method_collection = always)", async () => {
    await stripe.createCheckoutSession("cus_1", "price_p", "https://ok", "https://no", {
      trialDays: ent.PROMO_TRIAL_DAYS,
    });
    expect(lastParams().payment_method_collection).toBe("always");
  });

  it("applies the free month using the SAME constant that grants it", async () => {
    await stripe.createCheckoutSession("cus_1", "price_p", "https://ok", "https://no", {
      trialDays: ent.PROMO_TRIAL_DAYS,
    });
    expect(ent.PROMO_TRIAL_DAYS).toBe(30);
    expect(lastParams().subscription_data.trial_period_days).toBe(30);
  });

  it("is a subscription checkout, never a one-off payment", async () => {
    await stripe.createCheckoutSession("cus_1", "price_p", "https://ok", "https://no", {
      trialDays: 30,
    });
    expect(lastParams().mode).toBe("subscription");
  });

  it("advertises exactly one seat — no accidental quantity", async () => {
    await stripe.createCheckoutSession("cus_1", "price_p", "https://ok", "https://no", {
      trialDays: 30,
    });
    expect(lastParams()["line_items[0][quantity]"]).toBe("1");
  });
});

// ── L3 — THE AUTO-RENEW INVARIANT (the expensive one) ───────────────────────

describe("W155 L3 — checkout must NEVER cancel at period end (auto-renew)", () => {
  it("does not set cancel_at_period_end on the session params", async () => {
    await stripe.createCheckoutSession("cus_1", "price_p", "https://ok", "https://no", {
      trialDays: 30,
    });
    expect(lastParams()).not.toHaveProperty("cancel_at_period_end");
  });

  it("does not smuggle the flag through subscription_data either", async () => {
    await stripe.createCheckoutSession("cus_1", "price_p", "https://ok", "https://no", {
      trialDays: 30,
    });
    const sd = lastParams().subscription_data || {};
    expect(sd).not.toHaveProperty("cancel_at_period_end");
  });

  it("no-trial checkout (already used their promo) also auto-renews", async () => {
    await stripe.createCheckoutSession("cus_1", "price_p", "https://ok", "https://no", {});
    const p = lastParams();
    expect(p).not.toHaveProperty("cancel_at_period_end");
    expect(p).not.toHaveProperty("subscription_data");
    expect(p).not.toHaveProperty("payment_method_collection");
  });

  it("SOURCE GUARD — the checkout body contains no cancel_at_period_end", () => {
    const src = read("account/stripe-manager.js");
    const start = src.indexOf("async createCheckoutSession");
    expect(start).toBeGreaterThan(-1);
    // cut at the next method definition
    const nextMethod = src.indexOf("\n  async createPortalSession", start);
    const body = src.slice(start, nextMethod > -1 ? nextMethod : undefined);
    expect(body.length).toBeGreaterThan(100);
    expect(body).not.toContain("cancel_at_period_end");
  });

  it("a zero/negative trial falls back to a plain paid subscription", async () => {
    await stripe.createCheckoutSession("cus_1", "price_p", "https://ok", "https://no", {
      trialDays: 0,
    });
    const p = lastParams();
    expect(p).not.toHaveProperty("subscription_data");
    expect(p).not.toHaveProperty("payment_method_collection");
  });
});

// ── L4 / L5 — cancel any time, and undo it ──────────────────────────────────

describe("W155 L4/L5 — cancel any time, resume undoes it", () => {
  it("cancelSubscription sets cancel_at_period_end = true (never charged)", async () => {
    await stripe.cancelSubscription("sub_1");
    expect(calls[0].endpoint).toBe("/subscriptions/sub_1");
    expect(calls[0].method).toBe("POST");
    expect(lastParams().cancel_at_period_end).toBe("true");
  });

  it("resumeSubscription sets it back to false", async () => {
    await stripe.resumeSubscription("sub_1");
    expect(lastParams().cancel_at_period_end).toBe("false");
  });

  it("cancelling during the trial cannot bill the card (Stripe semantics)", async () => {
    // Trial + cancel_at_period_end ⇒ subscription ends at trial end with $0 invoiced.
    // The local contract is: cancellation is expressed ONLY via this flag.
    const src = read("account/stripe-manager.js");
    expect(src).toContain('cancel_at_period_end: "true"');
    // and no local charge/refund path was invented
    expect(src).not.toMatch(/\/charges|\/refunds/);
  });
});

// ── L7 — the cancel path is actually reachable from the UI ──────────────────

describe("W155 L7 — the cancel path is wired on the main side (no in-app entry while there is no paid plan)", () => {
  it("main process handles both billing-portal and billing-cancel", () => {
    const ipc = read("account/billing-ipc-handlers.js");
    expect(ipc).toContain('ipcMain.handle("billing-portal"');
    expect(ipc).toContain('ipcMain.handle("billing-cancel"');
  });

  it("preload exposes openPortal + cancel to the renderer", () => {
    const pre = read("preload-parts/memory-account.js");
    expect(pre).toContain('ipcRenderer.invoke("billing-portal")');
    expect(pre).toContain('ipcRenderer.invoke("billing-cancel")');
  });

  // [2026-12-12 re-anchor, Brian] Boss ruling 16:34: no paid plan for now; Pro is redone from scratch later.
  // Was: "the account screen calls them (not dead channels)". The account screen used to carry
  // openBillingPortal() / cancelSubscription() / openPricingPage() / inviteFamilyMember(); they were deleted
  // with the pricing page (test: w155-pro-lifecycle-contract.test.js, source: renderer/js/account-billing.js).
  // The IPC, preload and manager halves above are kept. When a paid plan returns, the renderer entry point
  // must be re-added AND this case flipped back to asserting that the screen calls it.
  it("the account screen carries no portal / cancel / pricing entry point (no paid plan)", () => {
    const ui = read("renderer/js/account-billing.js");
    expect(ui).not.toMatch(/billing\.openPortal/);
    expect(ui).not.toMatch(/billing\.cancel\(/);
    expect(ui).not.toMatch(/openBillingPortal|cancelSubscription|openPricingPage|inviteFamilyMember/);
  });

  it("billing-manager bridges to the Stripe portal + cancel", () => {
    const bm = read("account/billing-manager.js");
    expect(bm).toContain("createPortalSession");
    expect(bm).toContain("cancelSubscription");
  });
});

// ── L6 / L8 — no valid subscription ⇒ Free, but only on proof ───────────────

describe("W155 L6/L8 — Pro without a live subscription falls back to Free", () => {
  const hb = read("account/pro-heartbeat.js");

  it("the heartbeat exists and can remove Pro", () => {
    expect(hb).toContain("class ProHeartbeat");
    expect(hb).toMatch(/_downgrade|downgrade/);
  });

  it("revocation requires repeated authoritative proof (never on doubt)", () => {
    expect(hb).toContain("requiredInactiveChecks");
    // default is 2 — a raced checkout cannot be revoked by one tick
    expect(hb).toMatch(/requiredInactiveChecks\s*=\s*2|: 2/);
  });

  it("explicitly refuses to downgrade on transient failure", () => {
    expect(hb).toMatch(/NEVER DOWNGRADE ON DOUBT|could not verify/i);
  });

  it("free tier falls back to 5 Deep Tasks/day", () => {
    expect(hb).toContain("FREE_DAILY_DEEP_TASK_LIMIT = 5");
    expect(ent.FREE_DAILY_DEEP_TASK_LIMIT).toBe(5);
  });

  it("never invents a paid entitlement locally", () => {
    expect(hb).toMatch(/never grant|may never invent|not grant Pro/i);
  });
});

// ── P — pricing integrity ───────────────────────────────────────────────────

describe("W155 P — the prices the lifecycle charges are the locked ones", () => {
  it("monthly is $7.90 USD and yearly is $79 USD", () => {
    const cat = require("../../account/plan-catalog.js");
    const plans = cat.sellablePlans();
    const byId = Object.fromEntries(plans.map((p) => [p.id, p]));
    // amount is numeric; amountCents is what Stripe actually charges
    expect(byId.pro_monthly.amount).toBe(7.9);
    expect(byId.pro_monthly.amountCents).toBe(790);
    expect(byId.pro_monthly.currency).toBe("usd");
    expect(byId.pro_monthly.interval).toBe("month");
    expect(byId.pro_yearly.amount).toBe(79);
    expect(byId.pro_yearly.amountCents).toBe(7900);
    expect(byId.pro_yearly.currency).toBe("usd");
    expect(byId.pro_yearly.interval).toBe("year");
  });
});
