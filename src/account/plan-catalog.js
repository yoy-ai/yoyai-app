/**
 * YOY Plan Catalog — THE ONLY PLACE PRICES LIVE (Launch Bible §2).
 *
 * Locked by Boss 2026-10-31, RE-LOCKED 2026-11-09 (launch decisions): $7.90/mo + $79/yr.
 * Supersedes Bible §2 $29/$290. Do not "improve" these numbers:
 *   Pro  = $7.90 / month  (790 cents, USD — international currency)
 *   Pro  = $79.00 / year  (7900 cents, USD — 2 months free)
 *   Free = $0
 *   NO Team tier. NO Family. NO Ultimate. Do not build them.
 *
 * WHY THIS FILE EXISTS
 * Before this catalog, the sellable price list lived in three places with three
 * different answers: billing-manager._tierFromPrice() hard-coded an 8-entry
 * legacy table (Pro $7.90, Ultimate, Family), preload-billing.js documented
 * $7.90/$79, and renderer/pricing-inline.js rendered $7.90/$12.90/$19.90. Every
 * one of those contradicts the Bible. One catalog kills the drift.
 *
 * DESIGN RULES
 *  1. PURE. No electron, no network, no fs, no Stripe calls. Safe in main,
 *     preload, renderer and tests alike.
 *  2. DISPLAY + IDENTITY ONLY. This file never decides entitlement. Whether a
 *     user may run a Deep Task is entitlement-gate.js's job, still.
 *  3. NEVER SILENT (Bible §9.1). A missing Stripe env var must produce a
 *     sellable plan with checkoutReady:false and a user-facing notice — never
 *     an empty list and never a dead button.
 *  4. GRANDFATHERING, NOT DEMOTION. Legacy subscribers (the old $7.90 Pro and
 *     the retired Ultimate/Family price IDs) keep full paid access. They map to
 *     "pro" — which is now the top tier with unlimited Deep Tasks — so nobody
 *     who paid is ever given less than they bought. They are simply no longer
 *     sellable.
 *
 * @module account/plan-catalog
 */

const CURRENCY = "usd";

// ── LOCKED PRICES (Bible §2) — change only with Boss's written approval ──────
const MONTHLY_CENTS = 790;
const YEARLY_CENTS = 7900;

const PLAN_IDS = Object.freeze({
  MONTHLY: "pro_monthly",
  YEARLY: "pro_yearly",
});

/**
 * The complete set of things a human may buy. Exactly two. Forever two.
 * @type {Readonly<Object<string, object>>}
 */
const PLANS = Object.freeze({
  [PLAN_IDS.MONTHLY]: Object.freeze({
    id: PLAN_IDS.MONTHLY,
    tier: "pro",
    interval: "month",
    amountCents: MONTHLY_CENTS,
    currency: CURRENCY,
    envVar: "YOY_STRIPE_PRICE_PRO_MONTHLY",
    // Stripe LIVE price created 2026-11-09: price_1UZXwuHt4jAl42rwetCiUOfa ($7.90/mo).
    label: "Pro Monthly",
  }),
  [PLAN_IDS.YEARLY]: Object.freeze({
    id: PLAN_IDS.YEARLY,
    tier: "pro",
    interval: "year",
    amountCents: YEARLY_CENTS,
    currency: CURRENCY,
    envVar: "YOY_STRIPE_PRICE_PRO_YEARLY",
    // Stripe LIVE price: price_1UWsHhHt4jAl42rwLxpnmW6g ($79/yr).
    label: "Pro Yearly",
  }),
});

/** Stable order for UI. Monthly first (lower commitment barrier). */
const SELLABLE_PLAN_IDS = Object.freeze([PLAN_IDS.MONTHLY, PLAN_IDS.YEARLY]);

/**
 * Retired Stripe price IDs. Kept ONLY so existing subscribers keep access and
 * so old invoices/meters still resolve to a sane tier. Never offered for sale.
 */
const LEGACY_PRICE_IDS = Object.freeze({
  price_1T8AXEPlKfMJLamLsJhmJ9QN: { legacyTier: "pro", label: "Pro Monthly (legacy $7.90)" },
  price_1T8AYLPlKfMJLamLRTwxXlTJ: { legacyTier: "pro", label: "Pro Annual (legacy $79)" },
  price_1T8AZ9PlKfMJLamLhtNKGZVV: { legacyTier: "pro_family", label: "Pro Family Monthly (retired)" },
  price_1T8AZuPlKfMJLamLLLg613vg: { legacyTier: "pro_family", label: "Pro Family Annual (retired)" },
  price_1T8AbEPlKfMJLamL6RrpQ6Ut: { legacyTier: "ultimate", label: "Ultimate Monthly (retired)" },
  price_1T8AddPlKfMJLamLbP42ZNXe: { legacyTier: "ultimate", label: "Ultimate Annual (retired)" },
  price_1T8Ac2PlKfMJLamL0bfaoIfV: { legacyTier: "ultimate_family", label: "Ultimate Family Monthly (retired)" },
  price_1T8AcjPlKfMJLamLaGXfRrgo: { legacyTier: "ultimate_family", label: "Ultimate Family Annual (retired)" },
});

/** Shown whenever we can't take money — a visible instruction, never a void. */
const NOT_CONFIGURED_MESSAGE =
  "Card checkout isn't switched on in this build yet. Your free plan keeps working — " +
  "everything in the app is free during early access.";

const UNKNOWN_PLAN_MESSAGE = "That plan isn't available any more. YOY Pro is $7.90/month or $79/year.";

/**
 * Shown when someone tries to buy a RETIRED price id (the old $7.90 Pro, or the
 * retired Ultimate/Family plans). NEVER SILENT (Bible §9.1): it says plainly
 * that nothing was charged, that existing subscribers lose nothing, and what is
 * actually on offer — built from the catalog amounts so it can't drift.
 */
const LEGACY_CHECKOUT_MESSAGE =
  "That plan is retired and no longer for sale — nothing was charged. " +
  "YOY Pro is " +
  formatPrice(MONTHLY_CENTS, CURRENCY) +
  "/month or " +
  formatPrice(YEARLY_CENTS, CURRENCY) +
  "/year, and it includes everything the old plans did. " +
  "If you already subscribe to an old plan, you keep your access exactly as it is.";

// ── Internals ───────────────────────────────────────────────────────────────

function readEnv(env) {
  if (env && typeof env === "object") return env;
  return typeof process !== "undefined" && process.env ? process.env : {};
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Cents -> major units without float drift. */
function toMajorUnits(cents) {
  return Number.isFinite(cents) ? Math.round(cents) / 100 : 0;
}

// ── Public API — plans ──────────────────────────────────────────────────────

/** @returns {string[]} sellable plan ids, stable order */
function sellablePlanIds() {
  return SELLABLE_PLAN_IDS.slice();
}

/**
 * Look up a sellable plan by id.
 * @param {string} planId
 * @returns {object|null}
 */
function getPlan(planId) {
  const id = nonEmptyString(planId);
  if (!id) return null;
  return PLANS[id] || null;
}

/** @param {string} planId */

// ── Public API — price IDs ─────────────────────────────────────────────────

/**
 * The configured Stripe price ID for a sellable plan.
 * @param {string} planId
 * @param {object} [env]
 * @returns {string|null} null when the operator hasn't configured it yet
 */
function priceIdFor(planId, env) {
  const plan = getPlan(planId);
  if (!plan) return null;
  return nonEmptyString(readEnv(env)[plan.envVar]);
}

/**
 * Which sellable plan does this Stripe price ID belong to?
 * @param {string} priceId
 * @param {object} [env]
 * @returns {object|null} the plan, or null for legacy/unknown IDs
 */
function planForPriceId(priceId, env) {
  const id = nonEmptyString(priceId);
  if (!id) return null;
  for (const planId of SELLABLE_PLAN_IDS) {
    if (priceIdFor(planId, env) === id) return PLANS[planId];
  }
  return null;
}

/**
 * Is this a retired price ID we still honour for existing subscribers?
 * @param {string} priceId
 * @returns {object|null}
 */
function legacyPriceInfo(priceId) {
  const id = nonEmptyString(priceId);
  if (!id) return null;
  const hit = LEGACY_PRICE_IDS[id];
  if (!hit) return null;
  return Object.freeze({ priceId: id, legacy: true, sellable: false, ...hit });
}

/**
 * Normalise ANY caller input — plan id ("pro_monthly") or Stripe price id
 * ("price_…") — into a concrete, actionable resolution.
 *
 * Returns null for garbage so callers can surface a never-silent message
 * instead of opening a broken checkout.
 *
 * @param {string} input
 * @param {object} [env]
 * @returns {{priceId: string, planId: string|null, plan: object|null,
 *            legacy: boolean, sellable: boolean, tier: string}|null}
 */
function resolvePriceId(input, env) {
  const raw = nonEmptyString(input);
  if (!raw) return null;

  // Case 1: caller passed a sellable plan id.
  const plan = getPlan(raw);
  if (plan) {
    const priceId = priceIdFor(plan.id, env);
    if (!priceId) {
      // Plan is real but the operator hasn't wired Stripe. Not an error the
      // user should see as "broken" — surface checkoutReady:false instead.
      return Object.freeze({
        priceId: null,
        planId: plan.id,
        plan,
        legacy: false,
        sellable: false,
        tier: plan.tier,
        reason: "not_configured",
        message: NOT_CONFIGURED_MESSAGE,
      });
    }
    return Object.freeze({
      priceId,
      planId: plan.id,
      plan,
      legacy: false,
      sellable: true,
      tier: plan.tier,
    });
  }

  // Case 2: caller passed a Stripe price id we currently sell.
  const matched = planForPriceId(raw, env);
  if (matched) {
    return Object.freeze({
      priceId: raw,
      planId: matched.id,
      plan: matched,
      legacy: false,
      sellable: true,
      tier: matched.tier,
    });
  }

  // Case 3: retired price id — honoured for existing subscribers, not sellable.
  const legacy = legacyPriceInfo(raw);
  if (legacy) {
    return Object.freeze({
      priceId: raw,
      planId: null,
      plan: null,
      legacy: true,
      sellable: false,
      tier: "pro",
      reason: "legacy",
      message: UNKNOWN_PLAN_MESSAGE,
    });
  }

  // Case 4: unknown / garbage.
  return null;
}

/**
 * Map a Stripe price ID to a YOY tier. FAIL-SAFE: anything unrecognised is
 * "free" — an unknown price must never unlock paid capability.
 *
 * Retired price IDs map to "pro" (grandfathering): Pro is now the top tier with
 * unlimited Deep Tasks, so a retired Ultimate/Family subscriber gets full value.
 *
 * @param {string} priceId
 * @param {object} [env]
 * @returns {"pro"|"free"}
 */
function tierForPriceId(priceId, env) {
  const resolved = resolvePriceId(priceId, env);
  if (!resolved) return "free";
  if (resolved.tier === "pro") return "pro";
  return "free";
}

// ── Public API — display ───────────────────────────────────────────────────

/** Monthly x12 minus yearly. 9480 - 7900 = 1580 = exactly two months free ($15.80). */
function yearlySavingsCents() {
  return MONTHLY_CENTS * 12 - YEARLY_CENTS;
}

/** Rounded percentage saved by paying yearly (18% at the locked prices). */
function yearlySavingsPercent() {
  const gross = MONTHLY_CENTS * 12;
  if (!gross) return 0;
  return Math.round((yearlySavingsCents() / gross) * 100);
}

/**
 * Display-safe plan descriptors for the pricing page / wall.
 *
 * ALWAYS returns every sellable plan — never an empty array, never a bare
 * error. When Stripe isn't configured each entry carries checkoutReady:false
 * plus a notice, so the UI has something true and useful to say (Bible §9.1).
 *
 * @param {object} [env]
 * @returns {Array<object>}
 */
function sellablePlans(env) {
  return SELLABLE_PLAN_IDS.map((planId) => {
    const plan = PLANS[planId];
    const priceId = priceIdFor(planId, env);
    return Object.freeze({
      id: plan.id,
      planId: plan.id,
      tier: plan.tier,
      label: plan.label,
      interval: plan.interval,
      amount: toMajorUnits(plan.amountCents),
      amountCents: plan.amountCents,
      currency: plan.currency,
      priceLabel: formatPrice(plan.amountCents, plan.currency) + "/" + plan.interval,
      priceId: priceId || null,
      checkoutReady: !!priceId,
      notice: priceId ? null : NOT_CONFIGURED_MESSAGE,
      savingsPercent: plan.interval === "year" ? yearlySavingsPercent() : 0,
    });
  });
}

/**
 * "$7.90/month" — formatting only, no rounding games.
 * @param {number} cents
 * @param {string} [currency]
 * @returns {string}
 */
function formatPrice(cents, currency) {
  const amount = toMajorUnits(cents);
  const whole = Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
  const symbol = String(currency || CURRENCY).toLowerCase() === "aud" ? "A$" : "$";
  return symbol + whole;
}

/**
 * Why can't this plan be bought right now? Always returns a sentence.
 * @param {string} planId
 * @param {object} [env]
 * @returns {string|null} null when the plan is purchasable
 */
function unavailableReason(planId, env) {
  const plan = getPlan(planId);
  if (!plan) return UNKNOWN_PLAN_MESSAGE;
  if (!priceIdFor(planId, env)) return NOT_CONFIGURED_MESSAGE;
  return null;
}

/**
 * THE single answer to "may we open a checkout for this?" (Bible §2 + §9.1).
 *
 * billing-manager must not re-decide this. Before W110 it did: it kept an
 * env-gated escape hatch that still sold the retired $7.90 Pro / Ultimate /
 * Family price IDs, contradicting the locked "$7.90 or $79 only" rule. Retired
 * prices stay usable for GRANDFATHERING (existing subscribers keep access) but
 * must never be purchasable again.
 *
 * Every refusal carries a sentence a human can act on — never a dead button.
 *
 * @param {string} input plan id ("pro_monthly") or a Stripe price id
 * @param {object} [env]
 * @returns {{allowed: boolean, reason: string|null, message: string|null,
 *            resolved: object|null}}
 */
function checkoutDecision(input, env) {
  const resolved = resolvePriceId(input, env);

  if (!resolved) {
    return Object.freeze({
      allowed: false,
      reason: "unknown_plan",
      message: UNKNOWN_PLAN_MESSAGE,
      resolved: null,
    });
  }

  if (resolved.legacy) {
    return Object.freeze({
      allowed: false,
      reason: "legacy",
      message: LEGACY_CHECKOUT_MESSAGE,
      resolved,
    });
  }

  if (resolved.reason === "not_configured" || !resolved.priceId || resolved.sellable === false) {
    return Object.freeze({
      allowed: false,
      reason: "not_configured",
      message: resolved.message || NOT_CONFIGURED_MESSAGE,
      resolved,
    });
  }

  return Object.freeze({ allowed: true, reason: null, message: null, resolved });
}

// ── Public API — invariants ────────────────────────────────────────────────

/**
 * Self-check the locked Bible rules. Used by tests and by boot-time telemetry —
 * if this ever reports a violation, someone edited the pricing.
 *
 * @returns {{ok: boolean, violations: string[]}}
 */
function assertPricingLock() {
  const violations = [];
  const ids = Object.keys(PLANS);

  if (ids.length !== 2) violations.push(`expected 2 sellable plans, found ${ids.length}`);
  if (PLANS[PLAN_IDS.MONTHLY].amountCents !== 790) violations.push("monthly must be $7.90");
  if (PLANS[PLAN_IDS.YEARLY].amountCents !== 7900) violations.push("yearly must be $79.00");
  if (CURRENCY !== "usd") violations.push("currency must be USD");

  for (const forbidden of ["team", "family", "ultimate", "enterprise"]) {
    if (ids.some((id) => id.includes(forbidden))) violations.push(`forbidden tier in catalog: ${forbidden}`);
    if (Object.values(PLANS).some((p) => String(p.tier).includes(forbidden))) {
      violations.push(`forbidden tier label: ${forbidden}`);
    }
  }

  if (yearlySavingsCents() !== 1580) violations.push("yearly must save exactly 2 months ($15.80)");

  return { ok: violations.length === 0, violations };
}

// P2-2 batch 5 (2026-10-27) — export-surface trim, zero behaviour change:
//   • PLAN_IDS / SELLABLE_PLAN_IDS / getPlan de-exported. Definitions stay (all three are
//     used inside this file), but every external consumer reads PLANS / sellablePlans() /
//     sellablePlanIds() / priceIdFor() instead. Verified via \b grep across src/ scripts/
//     tools/ resources/ plus a repo-wide (docs + html + chat-web) sweep before removal.
//   • isSellablePlanId() deleted outright: zero callers anywhere in the repo (it was only
//     ever a `!!getPlan(planId)` wrapper; the sellable decision lives in checkoutDecision()).
module.exports = {
  CURRENCY,
  MONTHLY_CENTS,
  YEARLY_CENTS,
  PLANS,
  LEGACY_PRICE_IDS,
  NOT_CONFIGURED_MESSAGE,
  UNKNOWN_PLAN_MESSAGE,
  LEGACY_CHECKOUT_MESSAGE,
  sellablePlanIds,
  priceIdFor,
  planForPriceId,
  legacyPriceInfo,
  resolvePriceId,
  checkoutDecision,
  tierForPriceId,
  yearlySavingsCents,
  yearlySavingsPercent,
  sellablePlans,
  formatPrice,
  unavailableReason,
  assertPricingLock,
};
