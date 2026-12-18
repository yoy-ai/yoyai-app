/**
 * W145 — Pro entitlement heartbeat.
 *
 * Boss ruling, 21 Oct 2026:
 *   "pro version 一定要有有效嘅 subscription，如果唔係就會自動跌返落去
 *    free version … app 一定要有機制，pro version 個 heartbeat 同 Stripe +
 *    Supabase，make sure 百分百冇漏洞冇錯誤，全自動"
 *
 * THE BUG THIS EXISTS TO KILL
 * ───────────────────────────
 * `billing-manager.reconcileOnLaunch()` runs exactly once, at boot, and when
 * Stripe reports no active subscription it simply `return null`s. Nothing ever
 * revokes Pro. On top of that `account.getTier()` resolves
 * `subscription?.tier || profile?.tier` — and BOTH layers are only ever written
 * when Pro is *granted*. So a user who cancels, or whose card keeps failing,
 * stays Pro forever. This module is the periodic authority that takes Pro back.
 *
 * WHAT IT MAY AND MAY NOT DO
 * ──────────────────────────
 *   • It may REMOVE Pro (lapsed / cancelled / expired trial → free, 5 tasks/day)
 *   • It may HEAL to Pro (paid but tier never applied — the u006 failure mode)
 *   • It may never invent a paid entitlement out of thin air. Every promotion
 *     is driven by an `active`/`trialing` subscription that Stripe just
 *     confirmed; it never grants Pro locally on its own authority.
 *
 * NEVER DOWNGRADE ON DOUBT
 * ────────────────────────
 * A network blip, a Stripe 500, a timeout, a missing key — all of those mean
 * "I could not verify", NOT "this user is not paying". Downgrading a paying
 * customer costs real money and real trust, so only an authoritative
 * `inactive` verdict from Stripe counts, and it must be seen
 * `requiredInactiveChecks` times in a row (default 2, i.e. two ticks) so a
 * subscription that was created milliseconds ago but has not propagated yet
 * cannot be revoked by a tick that raced the checkout.
 *
 * Fail-soft by construction: every entry point swallows its own errors, the
 * interval is `unref()`d so it can never hold the process open, and ticks are
 * single-flight so a slow Stripe call cannot stack up.
 */

const DEFAULT_INTERVAL_MS = 15 * 60 * 1000; // 15 minutes
const DAY_MS = 24 * 60 * 60 * 1000;

/** Free-tier copy. Kept here (not inferred) so the notice can never drift. */
const FREE_DAILY_DEEP_TASK_LIMIT = 5;

class ProHeartbeat {
  /**
   * @param {object}   opts
   * @param {object}   opts.account    AccountManager (isLoggedIn/getTier/updateProfile/loadSubscription)
   * @param {object}   opts.billing    BillingManager (reconcileSubscription)
   * @param {object}  [opts.logger]
   * @param {Function}[opts.clock]     () => epoch ms
   * @param {Function}[opts.notify]    async ({kind,title,body,dedupeKey}) => void
   * @param {number}  [opts.intervalMs]              heartbeat period
   * @param {number}  [opts.requiredInactiveChecks]  consecutive inactive verdicts before revoking
   */
  constructor(opts = {}) {
    this.account = opts.account || null;
    this.billing = opts.billing || null;
    this.logger = opts.logger || console;
    this.clock = typeof opts.clock === "function" ? opts.clock : () => Date.now();
    this.notify = typeof opts.notify === "function" ? opts.notify : null;

    this.intervalMs =
      Number.isFinite(opts.intervalMs) && opts.intervalMs > 0 ? Math.floor(opts.intervalMs) : DEFAULT_INTERVAL_MS;

    this.requiredInactiveChecks =
      Number.isFinite(opts.requiredInactiveChecks) && opts.requiredInactiveChecks >= 1
        ? Math.floor(opts.requiredInactiveChecks)
        : 2;

    this._timer = null;
    this._inFlight = null;
    this._inactiveStreak = 0;
    this._notifiedKey = null;
    this._lastResult = null;
  }

  // ── lifecycle ────────────────────────────────────────────────────────────

  /**
   * Begin ticking. Runs one check immediately (fire-and-forget so boot is never
   * blocked by a Stripe round-trip), then every `intervalMs`.
   * @returns {this}
   */
  start() {
    if (this._timer) return this;

    this.checkOnce().catch((e) => {
      this.logger.warn?.("[ProHeartbeat] initial check failed (non-fatal):", e?.message);
    });

    this._timer = setInterval(() => {
      this.checkOnce().catch((e) => {
        this.logger.warn?.("[ProHeartbeat] tick failed (non-fatal):", e?.message);
      });
    }, this.intervalMs);

    // Never keep the Electron main process alive just for the heartbeat.
    if (this._timer && typeof this._timer.unref === "function") this._timer.unref();

    this.logger.info?.(`[ProHeartbeat] started (every ${Math.round(this.intervalMs / 60000)}m)`);
    return this;
  }

  /** Stop ticking. Safe to call repeatedly. */
  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    return this;
  }

  // ── one tick ─────────────────────────────────────────────────────────────

  /**
   * Run a single authoritative check. Never throws.
   * @returns {Promise<{verdict:string, action:string, [k:string]:any}>}
   */
  async checkOnce() {
    // Single-flight: a slow Stripe call must not stack up behind the interval.
    if (this._inFlight) return { verdict: "skipped", action: "busy" };

    this._inFlight = this._runCheck();
    try {
      return await this._inFlight;
    } finally {
      this._inFlight = null;
    }
  }

  async _runCheck() {
    if (!this.account || !this.billing) {
      return { verdict: "skipped", action: "not_wired" };
    }

    if (!this.account.isLoggedIn) {
      this._inactiveStreak = 0; // no identity ⇒ no verdict, not a downgrade
      return { verdict: "signed_out", action: "none" };
    }

    let res;
    try {
      res = await this.billing.reconcileSubscription({ now: this.clock() });
    } catch (e) {
      // Treat a thrown reconciliation as "unknown", never as "not paying".
      res = { verdict: "unknown", reason: "reconcile_threw", error: e?.message };
    }
    if (!res || typeof res !== "object" || !res.verdict) {
      res = { verdict: "unknown", reason: "no_verdict" };
    }

    const verdict = res.verdict;

    // W162 (Boss 2026-11-04): the HQ fleet is ALWAYS Pro (W161). The heartbeat
    // had no env guard, so a Stripe "inactive" verdict could revoke Pro on an
    // HQ machine. Reconciliation still runs — we just never punish an HQ
    // machine for an expected no-subscription state.
    if (process.env && process.env.YOY_BUILD_CONFIG) {
      this._inactiveStreak = 0;
      return { verdict: "active", action: "hq_env_keep_pro", detail: res };
    }

    if (verdict === "active") {
      this._inactiveStreak = 0;
      return await this._healToPro(res);
    }

    if (verdict === "grace") {
      // Stripe past_due inside its retry window: still a live subscription.
      this._inactiveStreak = 0;
      return { verdict, action: "grace_keep_pro", detail: res };
    }

    if (verdict !== "inactive") {
      // unknown / signed_out / no_stripe_key — cannot verify, must not punish.
      this._inactiveStreak = 0;
      return { verdict, action: "none", detail: res };
    }

    // Authoritative "no active subscription". Require corroboration.
    this._inactiveStreak += 1;
    if (this._inactiveStreak < this.requiredInactiveChecks) {
      return {
        verdict: "inactive",
        action: "confirm_pending",
        streak: this._inactiveStreak,
        required: this.requiredInactiveChecks,
        detail: res,
      };
    }

    return await this._downgrade(res);
  }

  /**
   * Stripe says active/trialing. If the local tier never caught up (the classic
   * "paid then closed the app" case) heal it here so the heartbeat fixes leaks
   * in BOTH directions.
   */
  async _healToPro(res) {
    const targetTier = res.tier === "pro" ? "pro" : null;
    if (!targetTier) return { verdict: "active", action: "none", detail: res };

    if (this.account.getTier() === "pro") {
      return { verdict: "active", action: "none", detail: res };
    }

    try {
      await this.account.updateProfile({ tier: targetTier });
      if (typeof this.account.loadSubscription === "function") {
        await this.account.loadSubscription();
      }
      this.logger.info?.(`[ProHeartbeat] healed local tier → ${targetTier}`);
      return { verdict: "active", action: "promoted", tier: targetTier, detail: res };
    } catch (e) {
      return { verdict: "active", action: "promote_failed", error: e?.message, detail: res };
    }
  }

  /**
   * Take Pro back. Clears BOTH layers that `getTier()` reads — the in-memory
   * subscription and the persisted `profile.tier` — because leaving either one
   * set is exactly the permanent-Pro leak this stage exists to close.
   */
  async _downgrade(res) {
    const wasTier = this.account.getTier();
    const profileWasPro = !!(this.account.profile && this.account.profile.tier === "pro");

    if (wasTier !== "pro" && !profileWasPro) {
      this._inactiveStreak = 0;
      return { verdict: "inactive", action: "already_free", tier: this.account.getTier(), detail: res };
    }

    try {
      // Layer 1 — in-memory subscription record.
      if (this.account.subscription) this.account.subscription = null;

      // Layer 2 — persisted profile tier (the one that leaked forever).
      await this.account.updateProfile({ tier: "free" });

      // Re-read the authoritative row so no stale Pro record survives.
      if (typeof this.account.loadSubscription === "function") {
        await this.account.loadSubscription();
      }
    } catch (e) {
      // Do NOT reset the streak: next tick must retry the revoke.
      this.logger.warn?.("[ProHeartbeat] downgrade failed (will retry):", e?.message);
      return { verdict: "inactive", action: "downgrade_failed", error: e?.message, detail: res };
    }

    const nowTier = this.account.getTier();
    this._inactiveStreak = 0;
    const notified = await this._notifyOnce(res);

    this.logger.info?.(`[ProHeartbeat] Pro revoked (${res.reason || "inactive"}) → tier=${nowTier}`);
    return { verdict: "inactive", action: "downgraded", tier: nowTier, notified, detail: res };
  }

  /**
   * Tell the user once per revoke. Boss's spec is explicit that a user who runs
   * out of quota should be nudged toward Pro — so losing Pro silently would be
   * the worst possible version of this moment.
   */
  async _notifyOnce(res) {
    const key = "pro_ended:" + (res.subscription?.id || res.reason || "unknown");
    if (this._notifiedKey === key) return false;
    this._notifiedKey = key;

    const payload = {
      kind: "pro_ended",
      dedupeKey: key,
      title: "Pro 已結束 — 已自動切換到 Free",
      body:
        `你嘅 Pro 訂閱已經冇有效狀態，所以自動切換返 Free：每日 ${FREE_DAILY_DEEP_TASK_LIMIT} 個深度工作。` +
        "傾計、分析、上網查資料照舊無限。隨時可以重新訂閱 Pro 解鎖無限深度工作。",
      dailyDeepTaskLimit: FREE_DAILY_DEEP_TASK_LIMIT,
      reason: res.reason || "inactive",
    };

    try {
      if (this.notify) await this.notify(payload);
    } catch (e) {
      // A failed notice must never block or reverse the revoke.
      this.logger.warn?.("[ProHeartbeat] notify failed (non-fatal):", e?.message);
    }
    return true;
  }
}

module.exports = {
  ProHeartbeat,
  DEFAULT_INTERVAL_MS,
  GRACE_DAYS: 7,
  DAY_MS,
  FREE_DAILY_DEEP_TASK_LIMIT,
};
