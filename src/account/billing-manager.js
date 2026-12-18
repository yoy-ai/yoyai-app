const logger = require("../runtime/logger.js");
/**
 * YOY Billing Manager
 * Orchestrates Stripe checkout → Supabase subscription sync
 * Bridges StripeManager + AccountManager
 *
 * PRICING LIVES IN plan-catalog.js — NOT HERE (Launch Bible §2).
 * This file may only *ask* the catalog what a thing costs and whether a Stripe
 * price ID is sellable. It must never hard-code an amount or a tier list.
 */
const { StripeManager } = require("./stripe-manager");
const planCatalog = require("./plan-catalog");
const { PROMO_TRIAL_DAYS } = require("./entitlements");
const { shell } = require("electron");

class BillingManager {
  constructor(accountManager, stripeSecretKey) {
    this.account = accountManager;
    this.stripe = new StripeManager(stripeSecretKey);
    this.customerId = null;

    // W110: this flag is dead. Legacy checkout is refused unconditionally now,
    // so anyone still setting it gets told rather than silently obeyed.
    if (String(process.env.YOY_STRIPE_BLOCK_LEGACY_CHECKOUT || "").trim()) {
      logger.warn(
        "[Billing] YOY_STRIPE_BLOCK_LEGACY_CHECKOUT is deprecated and ignored — " +
          "retired price IDs can never be sold (W110).",
      );
    }
  }

  // Initialize — load or create Stripe customer
  async initialize() {
    if (!this.account.isLoggedIn || !this.account.client.user) return;

    const profile = this.account.profile;
    if (profile?.stripe_customer_id) {
      this.customerId = profile.stripe_customer_id;
    } else {
      // Create Stripe customer and save to profile
      const customer = await this.stripe.getOrCreateCustomer(
        this.account.client.user.email,
        this.account.client.user.id,
        profile?.display_name,
      );
      this.customerId = customer.id;
      await this.account.updateProfile({ stripe_customer_id: customer.id });
    }
  }

  /**
   * Start checkout — opens Stripe Checkout in browser.
   *
   * Accepts either a sellable plan id ("pro_monthly" / "pro_yearly") or a raw
   * Stripe price id. Resolution and the "is this actually for sale?" decision
   * belong to the catalog, so there is exactly one answer.
   *
   * NEVER SILENT (Bible §9.1): an unresolvable or unconfigured request throws a
   * sentence the user can act on — it never opens a broken checkout tab.
   *
   * @param {string} planOrPriceId
   */
  async startCheckout(planOrPriceId, opts = {}) {
    // W110 — THE CATALOG DECIDES, UNCONDITIONALLY.
    //
    // This used to carry an escape hatch: a retired price id (the old $7.90 Pro,
    // plus the retired Ultimate/Family plans) could still be *sold* unless the
    // operator happened to set YOY_STRIPE_BLOCK_LEGACY_CHECKOUT=1. Default
    // behaviour sold plans the Bible retired, at prices the Bible forbids. Its
    // own follow-up gated removal on "once renderer/pricing-inline.js reads
    // plan-catalog" — that is now true (pricing-inline.js renders from
    // billing-get-plans, zero price literals), so the hatch is gone.
    //
    // Grandfathering is untouched: legacy price IDs still map to Pro via
    // tierForPriceId, so existing subscribers keep every bit of access. They are
    // simply not for sale again. Refusals always speak (Bible §9.1).
    const decision = planCatalog.checkoutDecision(planOrPriceId);

    if (!decision.allowed) {
      if (decision.reason === "legacy") {
        logger.warn(
          `[Billing] Refused checkout for RETIRED price id: ${decision.resolved?.priceId}` +
            ` (${decision.resolved?.label || "legacy"}) — not sellable (W110).`,
        );
      }
      throw new Error(decision.message);
    }

    const resolved = decision.resolved;

    if (!this.customerId) await this.initialize();

    // Boss-locked (Bible: PRO SUBSCRIPTION LIFECYCLE). Month 1 is $0 with the
    // card already captured, and Stripe auto-charges from month 2. The term is
    // decided HERE, never by the renderer: a UI that can ask for a trial can
    // also ask for ten of them.
    //
    // W156 — this used to read `opts.trialDays` only, and nothing in the real
    // chain (renderer -> IPC -> here) ever set it, so the free month was
    // unreachable in production: every checkout charged on day one.
    const trialDays =
      Number.isFinite(Number(opts?.trialDays)) && Number(opts.trialDays) > 0
        ? Math.floor(Number(opts.trialDays))
        : await this._resolvePromoTrialDays();

    // For Electron desktop app, use static success/cancel pages served from
    // deploy/chat-web/checkout/{success,cancel}/index.html.
    // The app polls for subscription status after checkout; the server-side
    // stripe-webhook is the authoritative tier sync if the app is closed.
    // {CHECKOUT_SESSION_ID} is substituted by Stripe and surfaced on the
    // success page as a support reference only (never used for entitlement).
    const session = await this.stripe.createCheckoutSession(
      this.customerId,
      resolved.priceId,
      "https://yoyai.io/checkout/success?session_id={CHECKOUT_SESSION_ID}",
      "https://yoyai.io/checkout/cancel",
      // trialDays === 0 means "charge today" (a returning subscriber).
      trialDays > 0 ? { trialDays } : {},
    );

    // Open checkout in default browser
    shell.openExternal(session.url);

    return {
      sessionId: session.id,
      url: session.url,
      planId: resolved.planId,
      amountCents: resolved.plan ? resolved.plan.amountCents : null,
    };
  }

  /**
   * How many free days the next Pro checkout should carry.
   *
   * 0 = charge today (returning subscriber). PROMO_TRIAL_DAYS = the locked
   * first-month-free window. We ask Stripe instead of keeping a local "used"
   * flag: the Bible forbids a local subscription truth, and a local flag would
   * also be wiped by a reinstall — handing out a second free month.
   *
   * FAIL-OPEN TOWARD THE PROMISE. If Stripe cannot be read we grant the promo
   * month: charging someone who was promised a free month costs a refund plus
   * their trust, while granting one extra month costs one month.
   *
   * @returns {Promise<number>}
   */
  async _resolvePromoTrialDays() {
    try {
      const subs = await this.stripe.listSubscriptions(this.customerId);
      const list = Array.isArray(subs?.data) ? subs.data : [];
      return list.length === 0 ? PROMO_TRIAL_DAYS : 0;
    } catch (e) {
      logger.warn(
        `[Billing] Could not read subscription history (${e.message}) — granting the promo month rather than charging early.`,
      );
      return PROMO_TRIAL_DAYS;
    }
  }

  // Open customer portal (manage subscription, change plan, cancel)
  async openCustomerPortal() {
    if (!this.customerId) await this.initialize();

    const session = await this.stripe.createPortalSession(this.customerId, "https://yoyai.io/portal/return");

    shell.openExternal(session.url);
    return { url: session.url };
  }

  // Poll for subscription status (call after checkout)
  async syncSubscription() {
    if (!this.customerId) return null;

    const subs = await this.stripe.listSubscriptions(this.customerId);
    const activeSub = subs.data?.find((s) => ["active", "trialing"].includes(s.status));

    if (activeSub) {
      // Determine tier from price ID
      const tier = this._tierFromPrice(activeSub.items.data[0]?.price?.id);

      // Update Supabase
      // Use service-level update via the account manager's client
      try {
        // First check if subscription record exists
        const existing = await this.account.client.query("subscriptions", {
          filter: `user_id=eq.${this.account.client.user.id}`,
          limit: 1,
        });

        const subData = {
          user_id: this.account.client.user.id,
          stripe_subscription_id: activeSub.id,
          stripe_price_id: activeSub.items.data[0]?.price?.id,
          tier: tier,
          status: activeSub.status,
          current_period_start: new Date(activeSub.current_period_start * 1000).toISOString(),
          current_period_end: new Date(activeSub.current_period_end * 1000).toISOString(),
          cancel_at_period_end: activeSub.cancel_at_period_end,
          trial_end: activeSub.trial_end ? new Date(activeSub.trial_end * 1000).toISOString() : null,
          // Migration 012 (subscription funnel v2): our own canonical trial
          // deadline. Mirrors Stripe trial_end so the renderer and gate can
          // answer "Pro 試用仲有幾多日" without re-asking Stripe.
          trial_ends_at: activeSub.trial_end ? new Date(activeSub.trial_end * 1000).toISOString() : null,
        };

        if (existing && existing.length > 0) {
          await this.account.client.update("subscriptions", subData, `user_id=eq.${this.account.client.user.id}`);
        } else {
          await this.account.client.insert("subscriptions", subData);
        }

        // Update user profile tier
        await this.account.updateProfile({ tier });

        // Reload subscription in account manager
        await this.account.loadSubscription();
      } catch (e) {
        console.error("[Billing] Sync error:", e.message);
      }

      return { tier, status: activeSub.status, subscription: activeSub };
    }

    return null;
  }

  // -- Reconcile subscription state from Stripe on launch ------------------
  // Fixes: user pays -> closes app before the client polls -> tier never applied.
  // Safe: no-op when not logged in or Stripe key missing; never throws.
  async reconcileOnLaunch() {
    try {
      if (!this.account?.isLoggedIn || !this.stripe?.secretKey) return null;
      if (!this.customerId) await this.initialize();
      if (!this.customerId) return null;
      const result = await this.syncSubscription();
      if (result) {
        logger.info(`[Billing] Launch reconcile: tier=${result.tier} status=${result.status}`);
      } else {
        logger.debug("[Billing] Launch reconcile: no active subscription");
      }
      return result;
    } catch (e) {
      logger.warn("[Billing] Launch reconcile failed (non-fatal):", e.message);
      return null;
    }
  }

  // ── Authoritative subscription verdict (W145) ────────────────────────────
  //
  // `syncSubscription()` answers "is there an active sub, and if so apply it".
  // Fine for the post-checkout poll, useless as an authority: when nothing is
  // active it returns null and changes nothing, so a lapsed subscriber keeps
  // Pro forever. This returns a definite VERDICT the heartbeat can act on:
  //
  //   "active"     → Stripe confirmed a live subscription (active | trialing)
  //   "grace"      → past_due but still inside Stripe's dunning window
  //   "inactive"   → Stripe authoritatively reports no live subscription
  //   "unknown"    → could not verify (no key / no customer / network / error)
  //   "signed_out" → no identity to ask about
  //
  // The inactive/unknown split is the whole point: only "inactive" may ever
  // cost a user their Pro. A network blip returns "unknown" and the heartbeat
  // leaves the entitlement untouched.
  //
  // Performs NO writes — a pure read of authority. Mutating the tier is the
  // heartbeat's job, so exactly one place in the codebase can take Pro away.
  //
  // @param {{now?:number}} [opts]
  // @returns {Promise<{verdict:string, reason?:string, tier?:string, status?:string, subscription?:object, graceUntil?:number}>}
  async reconcileSubscription(opts = {}) {
    const now = Number.isFinite(opts.now) ? opts.now : Date.now();
    const GRACE_DAYS = 7;
    const DAY_MS = 24 * 60 * 60 * 1000;

    if (!this.account?.isLoggedIn) {
      return { verdict: "signed_out" };
    }
    if (!this.stripe?.secretKey) {
      return { verdict: "unknown", reason: "no_stripe_key" };
    }

    if (!this.customerId) {
      try {
        await this.initialize();
      } catch (e) {
        return { verdict: "unknown", reason: "init_failed", error: e.message };
      }
    }
    if (!this.customerId) {
      return { verdict: "unknown", reason: "no_customer" };
    }

    let subs;
    try {
      subs = await this.stripe.listSubscriptions(this.customerId);
    } catch (e) {
      // Network / auth / rate-limit — MUST NOT be read as "not paying".
      return { verdict: "unknown", reason: "stripe_error", error: e.message };
    }

    const list = Array.isArray(subs?.data) ? subs.data : [];

    // 1️⃣ Live subscription wins.
    const live = list.find((s) => s && ["active", "trialing"].includes(s.status));
    if (live) {
      return {
        verdict: "active",
        tier: this._tierFromPrice(live.items?.data?.[0]?.price ? live.items.data[0].price.id : null),
        status: live.status,
        subscription: live,
      };
    }

    // 2️⃣ past_due = payment pending, still live in Stripe's own dunning window.
    // Revoking here would cut off a paying customer over a card that is about
    // to be retried, so it gets a bounded grace: 7 days past the period they
    // have already been billed for.
    const pastDue = list.find((s) => s && s.status === "past_due");
    if (pastDue) {
      const periodEnd = Number.isFinite(pastDue.current_period_end) ? pastDue.current_period_end * 1000 : 0;
      const graceUntil = periodEnd + GRACE_DAYS * DAY_MS;
      if (now < graceUntil) {
        return {
          verdict: "grace",
          reason: "past_due_in_grace",
          status: pastDue.status,
          subscription: pastDue,
          graceUntil,
        };
      }
      return {
        verdict: "inactive",
        reason: "past_due_expired",
        status: pastDue.status,
        subscription: pastDue,
        graceUntil,
      };
    }

    // 3️⃣ Stripe is authoritative and says: nothing live.
    return {
      verdict: "inactive",
      reason: list.length ? "no_live_subscription" : "no_subscription",
    };
  }

  /**
   * Map Stripe price ID → YOY tier via the plan catalog (Bible §2).
   *
   * Retired price ids map to "pro": Pro is now the top tier with unlimited
   * Deep Tasks, so a legacy Ultimate/Family subscriber is never demoted.
   * Anything unrecognised is "free" — an unknown price must not unlock paid.
   *
   * @param {string} priceId
   * @returns {"pro"|"free"}
   */
  _tierFromPrice(priceId) {
    return planCatalog.tierForPriceId(priceId);
  }

  /**
   * Plans for the pricing page. ALWAYS returns the full sellable set — never an
   * empty array (Bible §9.1). Amounts come from the catalog, never from the DB,
   * so a stale `stripe_prices` row can't advertise a wrong price.
   *
   * @returns {Promise<Array<object>>}
   */
  async getPlans() {
    let rows = [];
    try {
      rows =
        (await this.account.client.query("stripe_prices", {
          select: "*",
          filter: "is_active=eq.true",
        })) || [];
    } catch (e) {
      // Expected when offline / before the table is seeded. The catalog still
      // has a true answer, so this stays a warning, not a failure.
      logger.warn("[Billing] stripe_prices lookup failed, serving catalog:", e.message);
    }

    const byPriceId = new Map();
    for (const row of rows) {
      if (row?.id) byPriceId.set(row.id, row);
    }

    return planCatalog.sellablePlans().map((plan) => {
      const row = plan.priceId ? byPriceId.get(plan.priceId) : null;
      return {
        ...plan,
        // Alias kept for older renderers that read `nickname`.
        nickname: plan.label,
        is_active: plan.checkoutReady,
        source: row ? "stripe_prices" : "catalog",
      };
    });
  }

  // Cancel subscription
  async cancelSubscription() {
    const sub = this.account.subscription;
    if (!sub?.stripe_subscription_id) throw new Error("No active subscription");

    await this.stripe.cancelSubscription(sub.stripe_subscription_id);
    await this.syncSubscription();
    return { success: true };
  }

  // Resume (undo cancel)
  async resumeSubscription() {
    const sub = this.account.subscription;
    if (!sub?.stripe_subscription_id) throw new Error("No subscription to resume");

    await this.stripe.resumeSubscription(sub.stripe_subscription_id);
    await this.syncSubscription();
    return { success: true };
  }

  // Get billing status for UI
  getStatus() {
    const sub = this.account.subscription;
    return {
      customerId: this.customerId,
      tier: this.account.getTier(),
      hasSubscription: !!sub,
      status: sub?.status || "none",
      currentPeriodEnd: sub?.current_period_end || null,
      cancelAtPeriodEnd: sub?.cancel_at_period_end || false,
      // Subscription funnel v2 (Boss 2026-10-31): the single trial deadline
      // the UI counts down from. Stripe row wins; machine ledger second.
      trialEndsAt: sub?.trial_ends_at || sub?.trial_end || null,
    };
  }
}

module.exports = { BillingManager };
