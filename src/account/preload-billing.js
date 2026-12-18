/**
 * YOY Billing Preload Methods Documentation
 *
 * These methods should be added to the preload.js contextBridge as 'yoyBilling'
 * to expose billing functionality to the renderer process.
 *
 * Usage in renderer:
 *   window.yoyBilling.getPlans().then(...)
 *   window.yoyBilling.checkout(priceId).then(...)
 *   window.yoyBilling.getStatus().then(...)
 *   window.yoyBilling.sync().then(...)
 *   window.yoyBilling.openPortal().then(...)
 *   window.yoyBilling.cancel().then(...)
 *   window.yoyBilling.resume().then(...)
 */

// =============================================================================
// BILLING PRELOAD METHODS
// =============================================================================

/**
 * Get available subscription plans from Supabase
 * @returns {Promise<{success: boolean, plans?: Array, error?: string}>}
 *
 * Response format:
 * {
 *   success: true,
 *   plans: [
 *     {
 *       id: 'price_<configured>',
 *       nickname: 'Pro Monthly',
 *       amount: 2900,
 *       currency: 'aud',
 *       interval: 'month',
 *       tier: 'pro',
 *       is_family: false,
 *       is_active: true
 *     },
 *     ...
 *   ]
 * }
 */
window.yoyBilling.getPlans = () => ipcRenderer.invoke("billing-get-plans");

/**
 * Start Stripe checkout for a specific price
 * @param {string} priceId - A plan id ('pro_monthly' / 'pro_yearly') or the configured Stripe price id
 * @returns {Promise<{success: boolean, data?: {sessionId: string, url: string}, error?: string}>}
 *
 * Response format:
 * {
 *   success: true,
 *   data: {
 *     sessionId: 'cs_xxx',
 *     url: 'https://checkout.stripe.com/...'
 *   }
 * }
 *
 * Side effect: Opens Stripe Checkout in default browser
 */
window.yoyBilling.checkout = (priceId) => ipcRenderer.invoke("billing-checkout", priceId);

/**
 * Get current billing status
 * @returns {Promise<{success: boolean, data?: BillingStatus, error?: string}>}
 *
 * Response format:
 * {
 *   success: true,
 *   data: {
 *     customerId: 'cus_xxx',
 *     tier: 'pro',
 *     hasSubscription: true,
 *     status: 'active',
 *     currentPeriodEnd: '2026-04-07T00:00:00.000Z',
 *     cancelAtPeriodEnd: false
 *   }
 * }
 */
window.yoyBilling.getStatus = () => ipcRenderer.invoke("billing-status");

/**
 * Sync subscription status from Stripe (call after checkout completes)
 * @returns {Promise<{success: boolean, data?: {tier: string, status: string, subscription: object}, error?: string}>}
 *
 * Response format:
 * {
 *   success: true,
 *   data: {
 *     tier: 'pro',
 *     status: 'active',
 *     subscription: { ... }
 *   }
 * }
 */
window.yoyBilling.sync = () => ipcRenderer.invoke("billing-sync");

/**
 * Open Stripe Customer Portal (manage subscription, change plan, cancel)
 * @returns {Promise<{success: boolean, data?: {url: string}, error?: string}>}
 *
 * Response format:
 * {
 *   success: true,
 *   data: {
 *     url: 'https://billing.stripe.com/...'
 *   }
 * }
 *
 * Side effect: Opens Customer Portal in default browser
 */
window.yoyBilling.openPortal = () => ipcRenderer.invoke("billing-portal");

/**
 * Cancel subscription (will cancel at period end)
 * @returns {Promise<{success: boolean, data?: {success: boolean}, error?: string}>}
 */
window.yoyBilling.cancel = () => ipcRenderer.invoke("billing-cancel");

/**
 * Resume a canceled subscription (undo cancel)
 * @returns {Promise<{success: boolean, data?: {success: boolean}, error?: string}>}
 */
window.yoyBilling.resume = () => ipcRenderer.invoke("billing-resume");

// =============================================================================
// STRIPE PRICE IDS — DERIVED FROM THE PLAN CATALOG (Bible §2)
// =============================================================================
//
// WHY NO LITERALS LIVE HERE:
// This block used to hard-code eight Stripe prices — the old cheap Pro monthly
// and annual rates, plus the retired Pro Family and Ultimate tiers — and
// publish them on window.STRIPE_PRICES. Every one of those numbers contradicts
// the locked pricing ($29/month, $290/year, Pro only), so anything that read
// this table would have offered the wrong product at the wrong price.
//
// The canonical answer lives in exactly one place: src/account/plan-catalog.js.
// We derive from it instead, so this table can never drift again.
//
// RETIRED TIERS ARE ABSENT ON PURPOSE. Pro Family and Ultimate are grandfathered
// for existing subscribers inside billing-manager (they keep full Pro access),
// but they are not sellable and must never be advertised again.

/**
 * Build the legacy `window.STRIPE_PRICES` shape from the catalog.
 *
 * Kept as `pro.monthly` / `pro.annual` so older renderer snippets that read the
 * old shape keep working. The shape is preserved; the numbers are not.
 *
 * @param {object} catalog - the plan-catalog module
 * @returns {{pro: object, notice: string|null}}
 */
function buildStripePrices(catalog) {
  const plans = catalog.sellablePlans();
  const pro = {};

  for (const plan of plans) {
    const key = plan.interval === "year" ? "annual" : "monthly";
    pro[key] = {
      id: plan.priceId || null,
      name: plan.label,
      price: plan.amount,
      currency: String(plan.currency || "usd").toUpperCase(),
      interval: plan.interval,
      // NEVER SILENT (Bible §9.1): an unconfigured price still yields a real
      // entry carrying checkoutReady:false plus a sentence a human can act on.
      // It must never become a MISSING KEY — a renderer reading
      // `STRIPE_PRICES.pro.monthly.id` off undefined is a silent crash.
      checkoutReady: !!plan.checkoutReady,
      notice: plan.notice || null,
      savings: plan.savingsPercent ? "~" + plan.savingsPercent + "%" : undefined,
    };
  }

  const allReady = plans.length > 0 && plans.every((p) => p.checkoutReady);
  return {
    pro,
    notice: allReady ? null : catalog.NOT_CONFIGURED_MESSAGE,
  };
}

let STRIPE_PRICES;
try {
  // Preload runs in a Node context, so the pure catalog is safe to require here.
  STRIPE_PRICES = buildStripePrices(require("./plan-catalog"));
} catch (e) {
  // Even a broken require must not blank the pricing surface.
  STRIPE_PRICES = {
    pro: {},
    notice:
      "Pricing could not be loaded in this build. YOY Pro is $29/month or " +
      "$290/year — open Settings, then Account, to check your plan.",
  };
}

// Export for use in pricing page
if (typeof window !== "undefined") {
  window.STRIPE_PRICES = STRIPE_PRICES;
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = { buildStripePrices };
}
