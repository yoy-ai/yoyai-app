/**
 * YOY — Referral payout (W92)
 *
 * Launch Bible v1.0 §6 "Awards by stage":
 *   - Free, inside the 14-day honeymoon  -> +14 days (extends the honeymoon)
 *   - Free, past the honeymoon           -> +14 days unlimited (the strongest
 *                                            reward — they have no Pro to credit)
 *   - Pro                                -> **$29 credit via a Stripe ONE-OFF
 *                                            coupon. Never touch subscription
 *                                            logic.** (Bible §12 forbidden list)
 *
 * Before this module the award was plan-blind: `recordFriendCompletion()` paid
 * +14 days to everybody, so a Pro user got days they could not spend. This is
 * the decision layer that fixes that — and it is deliberately SEPARATE from
 * `referral-manager.js` so the referral layer stays independent of billing
 * (Bible §9.6). If Stripe is down, referrals still work.
 *
 * Doctrine: a friend's first Deep Task is a promise we already made. The reward
 * must NEVER evaporate. If the credit path is unavailable we fall back to days
 * and flag the award for reconciliation — we do not silently drop it.
 */

const logger = require("../runtime/logger.js");

/** Bible §6 — both sides always get 14 days. Locked. */
const REFERRAL_BONUS_DAYS = 14;

/** Bible §2 — Pro monthly = $29. The referral credit equals one month. */
const DEFAULT_CREDIT_CENTS = 2900;

const DEFAULT_CURRENCY = "usd";

const PRO_PLANS = new Set(["pro", "paid", "premium", "subscriber"]);
const PRO_MONTH_DAYS = 30;

// ---------------------------------------------------------------- env resolve

/**
 * Credit size in cents. Env-var interface so ops can move the credit without a
 * code change (Stripe price ids already live in env). Bible default: $29.
 * Ops note: set YOY_REFERRAL_CREDIT_CENTS only if the Pro price ever changes.
 */
function pickCreditCents(explicit) {
  if (Number.isFinite(explicit) && explicit > 0) return Math.floor(explicit);
  const env = Number(process.env.YOY_REFERRAL_CREDIT_CENTS);
  if (Number.isFinite(env) && env > 0) return Math.floor(env);
  return DEFAULT_CREDIT_CENTS;
}

/** ISO-4217 currency for the coupon. Default USD (Boss-locked: international).
 *  MUST match the Pro price currency, or the credit is unspendable (Bible §6). */
function pickCurrency(explicit) {
  if (typeof explicit === "string" && explicit.trim()) return explicit.trim().toLowerCase();
  const env = (process.env.YOY_REFERRAL_CREDIT_CURRENCY || "").trim();
  return env ? env.toLowerCase() : DEFAULT_CURRENCY;
}

/** Plan string -> "pro" | "free". Anything unknown is treated as free. */
function normalisePlan(value) {
  const p = String(value || "")
    .trim()
    .toLowerCase();
  return PRO_PLANS.has(p) ? "pro" : "free";
}

/** Accepts ISO strings or epoch ms; null when unusable. */
function toTs(value) {
  if (Number.isFinite(value)) return value;
  if (typeof value !== "string" || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

// ------------------------------------------------------------------ decision

/**
 * Decide WHAT to pay, before paying it. Pure — safe to unit test, and the UI
 * can call it to show the right promise ("+14 days" vs "$29 credit") before
 * the user has even invited anyone.
 *
 * @param {object} [input]
 * @param {string} [input.plan]              "pro" | "free" (anything else = free)
 * @param {number} [input.now]               epoch ms
 * @param {number|string} [input.trialEndsAt]     honeymoon end
 * @param {number|string} [input.bonusUntil]      bonus end
 * @param {number|string} [input.promoTrialUntil] Pro trial end
 * @param {number} [input.days]              days won (milestones can add more)
 * @param {number} [input.creditCents]       override
 * @param {string} [input.currency]          override
 * @returns {{kind:"days"|"credit", days:number, creditCents:number, currency:string, reason:string, label:string}}
 */
function resolveAwardForm(input = {}) {
  const plan = normalisePlan(input.plan);
  const now = Number.isFinite(input.now) ? input.now : Date.now();

  const months =
    Number.isFinite(input.milestoneMonths) && input.milestoneMonths > 0 ? Math.floor(input.milestoneMonths) : 0;
  const currency = pickCurrency(input.currency);

  // Bible §6 rung 20 — "lifetime Pro". No plan can out-spend it, so this rung
  // ignores the plan entirely: it is a grant, never a credit and never days.
  // It is also the one award a coupon can never express, which is exactly why
  // the payout needs a real grant path for it (see _lifetime).
  if (input.milestoneLifetime === true) {
    return Object.freeze({
      kind: "lifetime_pro",
      days: 0,
      creditCents: 0,
      currency,
      milestoneMonths: 0,
      reason: "milestone_lifetime_pro",
      label: "Lifetime Pro",
    });
  }

  if (plan === "pro") {
    // Bible §6: 3 referrals = +1 month Pro, 10 = +6 months Pro. A Pro user
    // cannot spend days, so the milestone is paid as its cash value stacked on
    // top of the normal $29 award — 10 referrals is therefore $29 x 7, not a
    // flat $29. Before this the whole ladder collapsed into one month.
    const perMonthCents = pickCreditCents(input.creditCents);
    const creditCents = perMonthCents * (1 + months);
    return Object.freeze({
      kind: "credit",
      days: 0,
      creditCents,
      currency,
      milestoneMonths: months,
      reason: months > 0 ? "pro_credit_with_milestone" : "pro_credit",
      label:
        months > 0
          ? `$${(creditCents / 100).toFixed(2)} Pro credit (award + ${months} month${months === 1 ? "" : "s"} milestone)`
          : `$${(creditCents / 100).toFixed(2)} Pro credit`,
    });
  }

  const endsAt = Math.max(toTs(input.trialEndsAt) || 0, toTs(input.bonusUntil) || 0, toTs(input.promoTrialUntil) || 0);
  const inHoneymoon = endsAt > now;
  const days =
    Number.isFinite(input.days) && input.days > 0 ? Math.max(1, Math.floor(input.days)) : REFERRAL_BONUS_DAYS;

  return Object.freeze({
    kind: "days",
    days,
    creditCents: 0,
    currency: "",
    milestoneMonths: months,
    reason: inHoneymoon ? "free_honeymoon" : "free_past_honeymoon",
    label: months > 0 ? `+${days} days (incl. milestone)` : `+${days} days`,
  });
}

/**
 * Never-silent copy for a refused award (Bible §5: the UI must always speak).
 * @param {object} [completion]
 */
function describeBlocked(completion = {}) {
  switch (completion?.reason) {
    case "yearly_cap":
      return "This year's referral rewards are maxed out (6). They reset next year — thanks for spreading the word.";
    case "manual_review":
      return "That referral is held for a quick safety check. Nothing is lost — we'll release it shortly.";
    case "same_machine":
      return "That account is on the same machine, so it doesn't count as a friend.";
    case "self_referral":
      return "You can't refer yourself — but you can still invite a friend and you'll both get 14 days.";
    case "already_awarded":
      return "That friend's reward was already paid. Check your referral panel for the full ledger.";
    default:
      return "No reward was paid for that referral yet. A friend earns it the moment they finish their first Deep Task.";
  }
}

// --------------------------------------------------------------------- payout

class ReferralPayout {
  /**
   * @param {object} [opts]
   * @param {object} [opts.counter]  DeepTaskCounter-like (needs addBonusDays)
   * @param {object} [opts.stripe]   StripeManager-like (createReferralCreditCoupon
   *                                 / creditCustomerBalance); optional
   * @param {() => number} [opts.clock]
   */
  constructor(opts = {}) {
    this.counter = opts.counter || null;
    this.stripe = opts.stripe || null;
    // Optional lifetime-Pro grant sink (entitlements / counter). Absent is a
    // supported state: the award is still recorded, never silently dropped.
    this.entitlements = opts.entitlements || null;
    this._clock = typeof opts.clock === "function" ? opts.clock : Date.now;
    // Hot-loop dedupe: the same award must never settle twice, even if a caller
    // forgets the ledger check.
    this._settled = new Set();
  }

  /** Display-only quote for the referral panel. No side effects. */
  quote(input = {}) {
    return resolveAwardForm({ ...input, now: input.now || this._clock() });
  }

  /**
   * Pay the award in the right currency of reward.
   *
   * @param {object} completion  result of referralManager.recordFriendCompletion()
   * @param {object} [ctx]
   * @param {string} [ctx.plan]            "pro" | "free"
   * @param {string} [ctx.customerId]      Stripe customer (Pro credit path)
   * @param {boolean} [ctx.daysAlreadyPaid] true when referral-manager's onBonus
   *                                        hook already granted the days — pass
   *                                        this to avoid double-paying.
   * @returns {Promise<object>} honest settlement record
   */
  async settle(completion = {}, ctx = {}) {
    const out = {
      settled: false,
      kind: null,
      days: 0,
      creditCents: 0,
      currency: "",
      totalBonusDays: null,
      fallback: false,
      needsReconcile: false,
      lifetimePro: false,
      pendingCreditCents: 0,
      reason: null,
      form: null,
      notice: "",
    };

    if (!completion || completion.awarded !== true) {
      out.reason = completion?.reason || "not_awarded";
      out.notice = describeBlocked(completion || {});
      return out;
    }

    const form = resolveAwardForm({
      plan: ctx.plan,
      now: Number.isFinite(ctx.now) ? ctx.now : this._clock(),
      days: completion.days,
      // The milestone is described by referral-manager but PAID here, because
      // only this layer knows the plan (Bible §9.6 keeps the two separate).
      milestoneMonths: Number.isFinite(completion.milestoneMonths) ? completion.milestoneMonths : 0,
      milestoneLifetime: completion.milestoneLifetime === true,
      creditCents: ctx.creditCents,
      currency: ctx.currency,
      trialEndsAt: ctx.trialEndsAt,
      bonusUntil: ctx.bonusUntil,
      promoTrialUntil: ctx.promoTrialUntil,
    });
    out.form = form;

    const dedupeKey = `${completion.friendCode || "unknown"}:${completion.totalAwards || 0}:${form.kind}`;
    if (this._settled.has(dedupeKey)) {
      out.reason = "already_settled";
      out.notice = describeBlocked({ reason: "already_awarded" });
      return out;
    }

    try {
      if (form.kind === "lifetime_pro") {
        const res = await this._lifetime(form, ctx);
        this._settled.add(dedupeKey);
        return { ...out, ...res, form };
      }

      if (form.kind === "credit") {
        const res = await this._credit(form, ctx);
        this._settled.add(dedupeKey);
        return { ...out, ...res, form };
      }

      const days = Number.isFinite(form.days) ? form.days : REFERRAL_BONUS_DAYS;
      const total = ctx.daysAlreadyPaid === true ? null : this._addDays(days);
      this._settled.add(dedupeKey);
      return {
        ...out,
        settled: true,
        kind: "days",
        days,
        totalBonusDays: total,
        notice: this._daysNotice(days, form.reason),
      };
    } catch (e) {
      logger.warn?.(`[ReferralPayout] settle failed: ${e.message}`);
      // Last line of defence — a promise already made is still honoured.
      const res = this._creditFallback(form, e.message, ctx);
      return { ...out, ...res, form };
    }
  }

  // ------------------------------------------------------------------ credit

  async _credit(form, ctx) {
    const stripe = this.stripe;
    const amountCents = form.creditCents;
    const currency = form.currency;

    if (!stripe || typeof stripe !== "object") {
      return this._creditFallback(form, "stripe_unavailable", ctx);
    }

    // Preferred: a customer balance credit. It discounts the next invoice and
    // never mutates the subscription object (Bible §12).
    if (ctx.customerId && typeof stripe.creditCustomerBalance === "function") {
      await stripe.creditCustomerBalance({
        customerId: ctx.customerId,
        amountCents,
        currency,
        description: "YOY referral reward — friend finished their first Deep Task",
        metadata: { kind: "referral_credit", friendCode: String(ctx.friendCode || "") },
      });
      return {
        settled: true,
        kind: "credit",
        creditCents: amountCents,
        currency,
        notice: `$${(amountCents / 100).toFixed(2)} Pro credit added — it comes off your next Pro invoice.`,
      };
    }

    // Second path: a one-off coupon the user can redeem.
    if (typeof stripe.createReferralCreditCoupon === "function") {
      const coupon = await stripe.createReferralCreditCoupon({
        amountOffCents: amountCents,
        currency,
        name: `YOY referral credit $${(amountCents / 100).toFixed(2)}`,
        metadata: { kind: "referral_credit", friendCode: String(ctx.friendCode || "") },
      });
      if (!coupon || (!coupon.id && !coupon.coupon)) {
        return this._creditFallback(form, "coupon_not_created", ctx);
      }
      return {
        settled: true,
        kind: "credit",
        creditCents: amountCents,
        currency,
        couponId: coupon.id || coupon.coupon || null,
        notice: `$${(amountCents / 100).toFixed(2)} Pro credit ready — it's attached to your account.`,
      };
    }

    return this._creditFallback(form, "no_credit_path", ctx);
  }

  /** Stripe missing/broken -> grant days instead of nothing; the pending credit
   *  is queued for reconciliation. Never silent, never lost. */
  _creditFallback(form, reason, ctx = {}) {
    // A milestone must not shrink to the base award when Stripe is down: the
    // months are converted to their day equivalent so the value survives, and
    // the cash amount is recorded in pendingCreditCents for reconciliation.
    const months = Number.isFinite(form?.milestoneMonths) ? form.milestoneMonths : 0;
    const days = REFERRAL_BONUS_DAYS + months * 30;
    let total = null;
    try {
      total = ctx.daysAlreadyPaid === true ? null : this._addDays(days);
    } catch (e) {
      logger.warn?.(`[ReferralPayout] day-grant failed: ${e.message}`);
    }
    logger.warn?.(`[ReferralPayout] Pro credit unavailable (${reason}) — granted ${days} days instead`);
    return {
      settled: true,
      kind: "days",
      days,
      creditCents: 0,
      pendingCreditCents: Number.isFinite(form?.creditCents) ? form.creditCents : 0,
      totalBonusDays: total,
      fallback: true,
      needsReconcile: true,
      reason: `credit_fallback:${reason}`,
      notice: `+${days} days unlocked now. Your Pro credit is being finalised and will land automatically.`,
    };
  }

  /**
   * Bible §6 rung 20 — lifetime Pro. Days and coupons cannot express "never
   * pay again", so this needs a real grant. We try whatever sink the app has
   * wired; if none exists yet the award is still settled and flagged for
   * reconciliation, with a sentence the UI can show. A promise already made
   * must never evaporate, and the wall must never be silent (Bible §5, §9.1).
   */
  async _lifetime(form, ctx = {}) {
    const sinks = [
      ["entitlements", "grantLifetimePro"],
      ["counter", "grantLifetimePro"],
      ["entitlements", "setLifetimePro"],
      ["counter", "setLifetimePro"],
    ];
    for (const [slot, fn] of sinks) {
      const target = this[slot];
      if (target && typeof target[fn] === "function") {
        try {
          await target[fn]({ reason: "referral_milestone", ...ctx });
          return {
            settled: true,
            kind: "lifetime_pro",
            lifetimePro: true,
            notice: "Lifetime Pro unlocked — you will never pay for YOY again. Your referrals earned that.",
          };
        } catch (e) {
          logger.warn?.(`[ReferralPayout] lifetime grant ${slot}.${fn} failed: ${e.message}`);
        }
      }
    }
    logger.warn?.("[ReferralPayout] lifetime Pro has no grant sink yet — recorded for reconciliation");
    return {
      settled: true,
      kind: "lifetime_pro",
      lifetimePro: true,
      needsReconcile: true,
      reason: "lifetime_no_grant_sink",
      notice: "Lifetime Pro unlocked and recorded — it is being applied to your account now.",
    };
  }

  // -------------------------------------------------------------------- days

  _addDays(days) {
    if (!this.counter || typeof this.counter.addBonusDays !== "function") return null;
    const total = this.counter.addBonusDays(days, this._clock());
    return Number.isFinite(total) ? total : null;
  }

  _daysNotice(days, reason) {
    const base = `+${days} days full power unlocked — a friend just finished their first Deep Task.`;
    if (reason === "free_past_honeymoon") {
      return `${base} You're back to unlimited Deep Tasks for ${days} days.`;
    }
    return base;
  }

  /** Next credit reward in months, for the "invite 3 -> +1 month Pro" dangle. */
  static milestoneMonths(count) {
    const n = Number.isFinite(count) ? Math.floor(count) : 0;
    if (n >= 20) return { months: null, label: "Lifetime Pro" };
    if (n >= 10) return { months: 6, label: "+6 months Pro" };
    if (n >= 3) return { months: 1, label: "+1 month Pro" };
    return { months: 0, label: "" };
  }
}

module.exports = {
  ReferralPayout,
  resolveAwardForm,
  describeBlocked,
  normalisePlan,
  pickCreditCents,

  REFERRAL_BONUS_DAYS,
};
