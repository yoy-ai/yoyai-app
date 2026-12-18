/**
 * W156 — THE FREE MONTH MUST ACTUALLY REACH STRIPE
 *
 * Boss ruling (21 Oct 2026), verbatim:
 *   "申請嘅時候應該已經要擺 credit card … 頭一個月免費唔扣錢 … 如果佢冇 cancel
 *    呢，我哋就會開始 subscription 就 auto payment … 佢哋可以隨時關咗條 subscription。"
 *
 * WHY THIS TEST EXISTS — THE BUG IT WAS BORN FROM
 * ──────────────────────────────────────────────
 * w155 pinned the lifecycle *inside* stripe-manager: given trialDays=30 it sets
 * trial_period_days and payment_method_collection=always. Those tests were green
 * for weeks. They were also irrelevant, because nothing in the real chain ever
 * passed trialDays:
 *
 *   pricing-inline.js:241  window.YOY.billing.checkout(priceId)     ← no opts
 *   billing-ipc-handlers.js:20  startCheckout(priceId)              ← no opts
 *   billing-manager.js:105  opts && opts.trialDays ? … : {}         ← {} always
 *   stripe-manager.js:85  Number(undefined) → NaN → no trial param
 *
 * Net effect: every real customer clicking "Subscribe Pro" was charged $29 on
 * day one. The free month existed only in the test file. That is the exact
 * failure mode the Bible calls out — a green unit test proving a function works
 * while nobody calls it correctly.
 *
 * So this suite tests the CHAIN, not the function:
 *   C1  a first-time buyer gets 30 free days, card captured up front
 *   C2  a returning subscriber is charged today (no second free month)
 *   C3  eligibility is Stripe's answer, never a local flag
 *   C4  Stripe unreadable ⇒ grant the month (fail toward the promise)
 *   C5  the term is decided in the main process, never by the renderer
 *   C6  the term is derived from PROMO_TRIAL_DAYS, never a literal 30
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "fs";
import path from "path";
import Module from "module";

// Under Node, require("electron") returns the PATH STRING to the binary, not the
// module — so BillingManager's `const { shell } = require("electron")` yields
// undefined and vi.mock() cannot intercept a CJS require. Patch the loader for
// this suite only, before the modules below are loaded.
const openExternal = vi.fn();
const _originalLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === "electron") return { shell: { openExternal } };
  return _originalLoad.call(this, request, ...rest);
};

const ent = require("../../account/entitlements.js");
const { BillingManager } = require("../../account/billing-manager.js");
const { StripeManager } = require("../../account/stripe-manager.js");

const ROOT = path.resolve(__dirname, "../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const MONTHLY_ENV = "YOY_STRIPE_PRICE_PRO_MONTHLY";
const YEARLY_ENV = "YOY_STRIPE_PRICE_PRO_YEARLY";

let savedEnv;

beforeEach(() => {
  savedEnv = {
    [MONTHLY_ENV]: process.env[MONTHLY_ENV],
    [YEARLY_ENV]: process.env[YEARLY_ENV],
  };
  process.env[MONTHLY_ENV] = "price_w156_monthly";
  process.env[YEARLY_ENV] = "price_w156_yearly";
});

afterEach(() => {
  for (const key of Object.keys(savedEnv)) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

function makeAccount() {
  return {
    isLoggedIn: false,
    client: { user: null },
    profile: null,
    updateProfile: vi.fn(async () => ({})),
  };
}

/** A BillingManager whose customer already exists (initialize() is not the subject). */
function makeBilling({ subs = [], listFails = false } = {}) {
  const bm = new BillingManager(makeAccount(), "sk_test_w156");
  bm.customerId = "cus_w156";
  bm.stripe = {
    listSubscriptions: vi.fn(async () => {
      if (listFails) throw new Error("stripe unreachable");
      return { data: subs };
    }),
    createCheckoutSession: vi.fn(async () => ({
      id: "cs_w156",
      url: "https://checkout.stripe.com/c/pay/cs_w156",
    })),
  };
  return bm;
}

const lastTerm = (bm) => {
  const args = bm.stripe.createCheckoutSession.mock.calls.at(-1);
  // createCheckoutSession(customerId, priceId, successUrl, cancelUrl, opts)
  return args[4];
};

// ── C1 — the free month really is requested ─────────────────────────────────

describe("W156 C1 — a first-time buyer gets the locked free month", () => {
  it("passes the promo term through to Stripe", async () => {
    const bm = makeBilling({ subs: [] });
    await bm.startCheckout("pro_monthly");
    expect(lastTerm(bm)).toEqual({ trialDays: ent.PROMO_TRIAL_DAYS });
    expect(ent.PROMO_TRIAL_DAYS).toBe(30);
  });

  it("works when the caller passes no options at all (the real call site)", async () => {
    // This is literally what billing-ipc-handlers.js does.
    const bm = makeBilling({ subs: [] });
    await bm.startCheckout("pro_monthly");
    expect(bm.stripe.createCheckoutSession.mock.calls.at(-1)[4]).toEqual({
      trialDays: 30,
    });
  });

  it("the real Stripe request carries trial_period_days AND the up-front card", async () => {
    const bm = makeBilling();
    const calls = [];
    bm.stripe = new StripeManager("sk_test_w156");
    bm.stripe._request = async (endpoint, method = "GET", params = {}) => {
      calls.push({ endpoint, method, params });
      if (endpoint.startsWith("/subscriptions?")) return { data: [] };
      return { id: "cs_w156", url: "https://checkout.stripe.com/x" };
    };

    await bm.startCheckout("pro_monthly");

    const checkout = calls.find((c) => c.endpoint === "/checkout/sessions");
    expect(checkout).toBeTruthy();
    expect(checkout.params.subscription_data.trial_period_days).toBe(30);
    // "申請嘅時候應該已經要擺 credit card" — a free month with no card on file is
    // not the deal Boss described.
    expect(checkout.params.payment_method_collection).toBe("always");
    // AUTO-RENEW: the checkout must never cancel on the user's behalf.
    expect(checkout.params.cancel_at_period_end).toBeUndefined();
    expect(checkout.params.mode).toBe("subscription");
  });

  it("yearly gets the same free month (one term, two intervals)", async () => {
    const bm = makeBilling({ subs: [] });
    await bm.startCheckout("pro_yearly");
    expect(lastTerm(bm)).toEqual({ trialDays: 30 });
  });
});

// ── C2 — no second free month ───────────────────────────────────────────────

describe("W156 C2 — a returning subscriber is charged today", () => {
  it("omits the trial when the customer already has subscription history", async () => {
    const bm = makeBilling({ subs: [{ id: "sub_old", status: "canceled" }] });
    await bm.startCheckout("pro_monthly");
    expect(lastTerm(bm)).toEqual({});
  });

  it("a live subscription also means zero free days", async () => {
    const bm = makeBilling({ subs: [{ id: "sub_live", status: "active" }] });
    await bm.startCheckout("pro_monthly");
    expect(lastTerm(bm)).toEqual({});
  });
});

// ── C3 — Stripe is the source of truth ──────────────────────────────────────

describe("W156 C3 — eligibility is asked, never remembered locally", () => {
  it("asks Stripe on every checkout", async () => {
    const bm = makeBilling({ subs: [] });
    await bm.startCheckout("pro_monthly");
    expect(bm.stripe.listSubscriptions).toHaveBeenCalledWith("cus_w156");
  });

  it("keeps no local 'trial used' flag", () => {
    const src = read("account/billing-manager.js");
    expect(src).not.toMatch(/trialUsed|promoUsed|hasUsedTrial/i);
  });
});

// ── C4 — fail toward the promise ────────────────────────────────────────────

describe("W156 C4 — if Stripe cannot be read, grant the month", () => {
  it("still applies the promo term when the history lookup throws", async () => {
    const bm = makeBilling({ listFails: true });
    await bm.startCheckout("pro_monthly");
    // Charging someone who was promised a free month costs a refund and their
    // trust; granting one extra month costs one month.
    expect(lastTerm(bm)).toEqual({ trialDays: 30 });
  });

  it("a malformed response is treated as 'cannot verify', not 'had one'", async () => {
    const bm = makeBilling();
    bm.stripe.listSubscriptions = vi.fn(async () => ({ data: null }));
    await bm.startCheckout("pro_monthly");
    expect(lastTerm(bm)).toEqual({ trialDays: 30 });
  });
});

// ── C5 — the renderer never decides price terms ─────────────────────────────

describe("W156 C5 — the term is decided in the main process", () => {
  it("the IPC handler forwards only the price id", () => {
    const src = read("account/billing-ipc-handlers.js");
    expect(src).toMatch(/startCheckout\(priceId\)/);
    expect(src).not.toMatch(/startCheckout\(priceId,\s*\{/);
  });

  it("no renderer page can reach a checkout or ask for its own trial length", () => {
    // [re-anchor 2026-12-12, Brian — Boss 16:07: no paid plan ships, the pricing page is deleted]
    // The page that used to call billing.checkout() is gone. Read the whole renderer tree
    // instead of one hard-coded file, so a future page cannot bring the call back either.
    const dir = path.join(ROOT, "renderer");
    const walk = (d) =>
      fs
        .readdirSync(d, { withFileTypes: true })
        .flatMap((e) =>
          e.isDirectory() ? (e.name === "node_modules" ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)],
        );
    const offenders = walk(dir)
      .filter((f) => f.endsWith(".js") || f.endsWith(".html"))
      .filter((f) => {
        const text = fs.readFileSync(f, "utf8");
        return text.includes("billing.checkout(") || text.includes("trialDays");
      });
    expect(offenders.map((f) => path.relative(ROOT, f))).toEqual([]);
  });
});

// ── C6 — derive, never hard-code ────────────────────────────────────────────

describe("W156 C6 — the term comes from PROMO_TRIAL_DAYS", () => {
  it("billing-manager imports the constant", () => {
    const src = read("account/billing-manager.js");
    expect(src).toMatch(/require\("\.\/entitlements"\)/);
    expect(src).toMatch(/PROMO_TRIAL_DAYS/);
  });

  it("billing-manager contains no bare trial length", () => {
    const src = read("account/billing-manager.js");
    expect(src).not.toMatch(/trialDays\s*=\s*\d+/);
    expect(src).not.toMatch(/trial_period_days\s*[:=]\s*\d+/);
  });

  it("the resolver is a documented, testable seam", () => {
    const src = read("account/billing-manager.js");
    expect(src).toMatch(/_resolvePromoTrialDays\s*\(/);
    expect(src).toMatch(/FAIL-OPEN TOWARD THE PROMISE/);
  });
});
