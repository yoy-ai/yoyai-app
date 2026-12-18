/**
 * YOY Stripe Manager
 * Handles checkout sessions, subscription management, customer portal
 * Runs in Electron main process — uses Stripe REST API directly (no npm dep)
 */
class StripeManager {
  constructor(secretKey) {
    this.secretKey = secretKey;
    this.baseUrl = "https://api.stripe.com/v1";
  }

  // Helper: make Stripe API call
  async _request(endpoint, method = "GET", params = {}) {
    const url = this.baseUrl + endpoint;
    const headers = {
      Authorization: "Basic " + Buffer.from(this.secretKey + ":").toString("base64"),
      "Content-Type": "application/x-www-form-urlencoded",
    };

    const options = { method, headers, signal: AbortSignal.timeout(20000) };
    if (method !== "GET" && Object.keys(params).length > 0) {
      options.body = new URLSearchParams(this._flattenParams(params)).toString();
    }

    const res = await fetch(url, options);
    const data = await res.json();
    if (data.error) throw new Error(data.error.message);
    return data;
  }

  // Flatten nested params for Stripe's form encoding
  _flattenParams(obj, prefix = "") {
    const result = {};
    for (const [key, value] of Object.entries(obj)) {
      const fullKey = prefix ? `${prefix}[${key}]` : key;
      if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        Object.assign(result, this._flattenParams(value, fullKey));
      } else {
        result[fullKey] = String(value);
      }
    }
    return result;
  }

  // Create or get Stripe customer for a user
  async getOrCreateCustomer(email, userId, displayName) {
    // Search for existing customer by email
    const existing = await this._request("/customers?email=" + encodeURIComponent(email));
    if (existing.data && existing.data.length > 0) {
      return existing.data[0];
    }
    // Create new customer
    return await this._request("/customers", "POST", {
      email,
      name: displayName || email,
      metadata: { yoy_user_id: userId },
    });
  }

  // Create Checkout Session for subscription
  //
  // Boss-locked Pro terms:
  //   "Pro 有一個月 free，跟住就攞佢哋 credit card 去做"
  //   "嗰個月隨時可以 free cancellation，唔會有 charge，係 cooling off period"
  //
  // Stripe does all three natively, so nothing is re-implemented locally:
  //   subscription_data[trial_period_days]  -> first invoice only AFTER the trial
  //   payment_method_collection=always      -> card captured at checkout
  //   cancel during trial                   -> subscription ends, never charged
  //
  // When trialDays is omitted the session is a plain paid subscription, which is
  // the correct path for someone who already used their one promo trial.
  async createCheckoutSession(customerId, priceId, successUrl, cancelUrl, opts = {}) {
    const params = {
      customer: customerId,
      mode: "subscription",
      "line_items[0][price]": priceId,
      "line_items[0][quantity]": "1",
      success_url: successUrl,
      cancel_url: cancelUrl,
      allow_promotion_codes: "true",
    };

    const trialDays = Number(opts?.trialDays);
    if (Number.isFinite(trialDays) && trialDays > 0) {
      params.subscription_data = { trial_period_days: Math.floor(trialDays) };
      // A free month is only a cooling-off window if the card is already on
      // file — without this Stripe would collect the card after the trial and
      // "cancel any time this month, never charged" would still hold, but the
      // user would have had a free month without ever committing. Boss wants the
      // card up front.
      params.payment_method_collection = "always";
    }

    return await this._request("/checkout/sessions", "POST", params);
  }

  // Create Customer Portal session (manage subscription)
  async createPortalSession(customerId, returnUrl) {
    return await this._request("/billing_portal/sessions", "POST", {
      customer: customerId,
      return_url: returnUrl,
    });
  }

  // Get subscription details
  async getSubscription(subscriptionId) {
    return await this._request("/subscriptions/" + subscriptionId);
  }

  // Cancel subscription at period end
  async cancelSubscription(subscriptionId) {
    return await this._request("/subscriptions/" + subscriptionId, "POST", {
      cancel_at_period_end: "true",
    });
  }

  // Resume canceled subscription (undo cancel)
  async resumeSubscription(subscriptionId) {
    return await this._request("/subscriptions/" + subscriptionId, "POST", {
      cancel_at_period_end: "false",
    });
  }

  // List customer's subscriptions
  async listSubscriptions(customerId) {
    return await this._request("/subscriptions?customer=" + customerId + "&status=all&limit=5");
  }

  // ── Referral credit (Launch Bible §6) ──────────────────────────────────────
  //
  // A Pro referral award is a $29 credit, NOT extra days (a Pro user has no
  // daily cap to extend). Bible §12 is explicit: never modify subscription
  // logic for referral credits — use a one-off coupon / customer balance.

  /**
   * Create a ONE-OFF coupon worth the referral credit.
   * duration: "once" means it applies to a single invoice and then dies.
   *
   * @param {object} [opts]
   * @param {number} [opts.amountOffCents]  default $29.00
   * @param {string} [opts.currency]        default aud
   * @param {string} [opts.name]
   * @param {object} [opts.metadata]
   * @returns {Promise<object>} Stripe coupon object
   */
  async createReferralCreditCoupon(opts = {}) {
    const amountOff =
      Number.isFinite(opts.amountOffCents) && opts.amountOffCents > 0 ? Math.floor(opts.amountOffCents) : 2900;
    const currency = typeof opts.currency === "string" && opts.currency ? opts.currency.toLowerCase() : "usd";
    return await this._request("/coupons", "POST", {
      amount_off: amountOff,
      currency,
      duration: "once",
      name: opts.name || "YOY referral credit " + (amountOff / 100).toFixed(2),
      metadata: opts.metadata || {},
    });
  }

  /**
   * Wrap a coupon in a promotion code the user can actually redeem.
   * @param {string} couponId
   * @param {object} [opts]
   */
  async createPromotionCode(couponId, opts = {}) {
    if (!couponId) throw new Error("couponId is required");
    const params = {
      coupon: couponId,
      metadata: opts.metadata || {},
    };
    if (typeof opts.code === "string" && opts.code.trim()) {
      params.code = opts.code.trim().toUpperCase();
    }
    if (Number.isFinite(opts.expiresAt)) {
      params.expires_at = Math.floor(opts.expiresAt / 1000);
    }
    if (Number.isFinite(opts.maxRedemptions) && opts.maxRedemptions > 0) {
      params.max_redemptions = Math.floor(opts.maxRedemptions);
    }
    return await this._request("/promotion_codes", "POST", params);
  }

  /**
   * Credit the customer's balance directly — the cleanest reward that never
   * touches the subscription. A negative balance_transaction becomes a credit
   * on the next invoice.
   *
   * @param {object} opts
   * @param {string} opts.customerId
   * @param {number} opts.amountCents  positive number; sent negative (a credit)
   * @param {string} [opts.currency]
   * @param {string} [opts.description]
   * @param {object} [opts.metadata]
   */
  async creditCustomerBalance(opts = {}) {
    const customerId = typeof opts.customerId === "string" ? opts.customerId.trim() : "";
    if (!customerId) throw new Error("customerId is required");
    const amount = Number.isFinite(opts.amountCents) ? Math.abs(Math.floor(opts.amountCents)) : 2900;
    if (amount <= 0) throw new Error("amountCents must be > 0");
    const currency = typeof opts.currency === "string" && opts.currency ? opts.currency.toLowerCase() : "usd";
    return await this._request("/customers/" + encodeURIComponent(customerId) + "/balance_transactions", "POST", {
      amount: -amount,
      currency,
      description: opts.description || "YOY referral credit",
      metadata: opts.metadata || {},
    });
  }

  /** Read the customer so the UI can show available credit. */
  async getCustomerBalance(customerId) {
    if (!customerId) throw new Error("customerId is required");
    return await this._request("/customers/" + encodeURIComponent(customerId));
  }
}

module.exports = { StripeManager };
