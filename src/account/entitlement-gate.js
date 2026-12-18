/**
 * YOY Developer: Entitlement Gate
 *
 * The single checkpoint the tool executor calls before running anything that
 * touches the user's machine. Ties together:
 *
 *   entitlements.evaluateAccess()  -> am I unlimited right now?
 *   deep-task-classifier           -> is this a billable action?
 *   DeepTaskCounter                -> charge / reuse / block + the meter
 *
 * Two modes (Launch Bible v2.0 §8 — staged rollout):
 *   "observe" (default) : decide and LOG, never block. Safe to ship before
 *                         Stripe/Supabase are live; gives us real usage data.
 *   "enforce"           : decide and block when the Free quota is exhausted.
 *
 * Hard rule: FAIL OPEN. Any internal error resolves to "allow". Charging or
 * blocking a user because of our own bug is worse than giving a task away.
 */

const { isDeepTaskTool } = require("./deep-task-classifier.js");
const {
  isEarlyAccess,
  evaluateAccess,
  describeAccess,
  FREE_DAILY_DEEP_TASK_LIMIT,
  FULL_TRIAL_DAYS,
  PROMO_TRIAL_DAYS,
  DAY_MS,
  computeTrialEnd,
} = require("./entitlements.js");
const { DeepTaskCounter } = require("./deep-task-counter.js");
const logger = require("../runtime/logger.js");
const { ReferralPayout } = require("./referral-payout.js");
const { ReferralNotifier } = require("./referral-notifier.js");
const { MilestoneRegrantQueue, copy: regrantCopy } = require("./referral-milestone-retry.js");

const VALID_MODES = new Set(["observe", "enforce"]);

class EntitlementGate {
  /**
   * @param {object} [opts]
   * @param {DeepTaskCounter} [opts.counter]
   * @param {object} [opts.accountManager]  needs getTier(); optional
   * @param {"observe"|"enforce"} [opts.mode]
   * @param {() => number} [opts.clock]
   */
  constructor(opts = {}) {
    // Duck-typed on purpose: any ledger implementing the counter contract can
    // be injected (tests, or a future cloud-synced implementation). Only fall
    // back to the local counter when nothing usable was supplied.
    this.counter =
      opts.counter && typeof opts.counter.beginOrContinue === "function" ? opts.counter : new DeepTaskCounter();
    this.accountManager = opts.accountManager || null;
    this._clock = typeof opts.clock === "function" ? opts.clock : Date.now;
    this.mode = this._resolveMode(opts.mode);
    // EARLY ACCESS (2026-12-02): free-for-all period — see entitlements.js.
    // Injectable so tests can pin either side without env gymnastics.
    this._earlyAccess = opts.earlyAccess === undefined ? isEarlyAccess() : opts.earlyAccess === true;
    this._taskKey = null;
    this._turnSeq = 0;
    this._lastDecision = null;
    // Referral manager is built lazily (see _getReferral) so this module keeps
    // working in contexts where referral state is irrelevant.
    this._referral = opts.referral === undefined ? undefined : opts.referral;
    // Referral payout: plan-aware reward (Free -> days, Pro -> $29 credit).
    this.stripe = opts.stripe || null;
    this._payout = opts.payout || null;
    // Referral notifier: Bible §6 "YOY notifies A personally". Optional — a
    // failed notification must never affect the award or billing.
    this._notifier = opts.notifier || null;
    // Pricing store: Supabase mirror for machine_trials / referral_codes /
    // referrals / stripe_events (Launch Bible 7). Mirror only - never a
    // dependency, never awaited on the tool path. undefined = not built yet;
    // null = built and unavailable (same sentinel as _referral).
    this._pricingStore = opts.pricingStore === undefined ? undefined : opts.pricingStore;
    // §10 activation stamp: the FIRST real Deep Task is the one moment a cloud
    // chatbot structurally cannot fake, so it is what the launch gate measures.
    // undefined = not built yet; null = built and unavailable (same sentinel as
    // _referral / _pricingStore). Injectable for tests.
    this._activationStamp = opts.activationStamp === undefined ? undefined : opts.activationStamp;
    this._stampedFirstDeepTask = false;
  }

  _resolveMode(explicit) {
    if (VALID_MODES.has(explicit)) return explicit;
    const fromEnv = (process.env.YOY_ENTITLEMENTS_MODE || "").trim().toLowerCase();
    if (VALID_MODES.has(fromEnv)) return fromEnv;
    return "observe"; // never block by default
  }

  setMode(mode) {
    if (VALID_MODES.has(mode)) this.mode = mode;
    return this.mode;
  }

  isEnforced() {
    return this.mode === "enforce";
  }

  /** EARLY ACCESS: true during the free-launch period (see entitlements.js). */
  isEarlyAccess() {
    return this._earlyAccess === true;
  }

  /** Called by the chat layer at the start of every user instruction. */
  beginUserTurn(explicitKey) {
    this._turnSeq += 1;
    this._taskKey = explicitKey || `turn-${this._turnSeq}`;
    return this._taskKey;
  }

  getTaskKey() {
    return this._taskKey || "turn-1";
  }

  /** Current tier from the account manager, defaulting safely to free. */
  _tier() {
    try {
      // W162 (Boss 2026-11-04): the HQ env bypass must hold at the enforcement
      // point itself. Previously it lived only inside account-manager.getTier(),
      // so any broken/absent accountManager wiring silently resolved to "free"
      // and walled an HQ agent mid-task (observed: HugoDay 2026-11-04 despite
      // the env being set on the process).
      if (process.env && process.env.YOY_BUILD_CONFIG) return "pro";
      if (this.accountManager && typeof this.accountManager.getTier === "function") {
        return this.accountManager.getTier();
      }
    } catch (e) {
      logger.debug?.(`[EntitlementGate] tier lookup failed: ${e.message}`);
    }
    return "free";
  }

  /**
   * Current access snapshot (also the payload for the UI meter).
   * @param {{now?: number}} [opts]
   */
  getAccess(opts = {}) {
    const now = Number.isFinite(opts.now) ? opts.now : this._clock();
    try {
      // EARLY ACCESS: unlimited, no clock, no quota, nothing to sell.
      if (this.isEarlyAccess()) {
        return {
          tier: "free",
          unlimited: true,
          reason: "early_access",
          limit: null,
          used: 0,
          remaining: null,
          trialEndsAt: null,
          trialDaysLeft: 0,
          machineId: this._machineIdSafe(),
          taskKey: this.getTaskKey(),
          mode: this.mode,
          label: "Early Access — 免費任用",
        };
      }
      this.counter.ensureTrialStarted(now); // idempotent; machine-bound
      const status = this.counter.getStatus(now);
      const base = evaluateAccess({
        tier: this._tier(),
        trialStartedAt: status.trialStartedAt,
        bonusDays: status.bonusDays,
        bonusUntil: status.bonusUntil,
        consumedToday: status.used,
        dailyLimit: status.limit,
        now,
      });
      // Pro trial (Bible §5 choice b) outranks the free quota but never the
      // paid tier — a paying customer must never be downgraded by a trial.
      const promoTrialUntil = Number.isFinite(status.promoTrialUntil) ? status.promoTrialUntil : null;
      const onPromoTrial = promoTrialUntil !== null && promoTrialUntil > now && base.reason !== "paid";
      const promoDaysLeft = onPromoTrial ? Math.max(1, Math.ceil((promoTrialUntil - now) / DAY_MS)) : 0;
      const access = onPromoTrial
        ? {
            ...base,
            unlimited: true,
            reason: "pro_trial",
            limit: null,
            remaining: null,
            trialEndsAt: new Date(promoTrialUntil).toISOString(),
            trialDaysLeft: promoDaysLeft,
          }
        : base;
      return {
        ...access,
        machineId: this._machineIdSafe(),
        taskKey: this.getTaskKey(),
        mode: this.mode,
        label: onPromoTrial ? `Pro 試用中 — 仲有 ${promoDaysLeft} 日` : describeAccess(access),
      };
    } catch (e) {
      logger.warn?.(`[EntitlementGate] getAccess failed (fail-open): ${e.message}`);
      return {
        tier: "free",
        unlimited: true,
        reason: "fail_open",
        limit: FREE_DAILY_DEEP_TASK_LIMIT,
        used: 0,
        remaining: FREE_DAILY_DEEP_TASK_LIMIT,
        trialEndsAt: null,
        trialDaysLeft: 0,
        mode: this.mode,
        label: "",
        error: e.message,
      };
    }
  }

  _machineIdSafe() {
    try {
      return require("./machine-identity.js").getMachineId();
    } catch (_) {
      return null;
    }
  }

  /**
   * Pre-flight for one tool call.
   *
   * @param {string} toolName
   * @param {{taskKey?: string, now?: number}} [opts]
   * @returns {{allow: boolean, deep: boolean, metered: boolean, action: string,
   *            reason: string, status?: object, notice?: object}}
   */
  checkTool(toolName, opts = {}) {
    const deep = isDeepTaskTool(toolName);
    if (!deep) {
      return { allow: true, deep: false, metered: false, action: "free", reason: "not_a_deep_task" };
    }

    // EARLY ACCESS: everything is free and unmetered; nothing can be blocked —
    // the flag outranks even "enforce" mode, so a misconfigured mode env
    // cannot wall a free-launch user.
    if (this.isEarlyAccess()) {
      const early = {
        allow: true,
        deep: true,
        metered: false,
        action: "early_access",
        reason: "early_access",
        unlimited: true,
        wouldBlock: false,
      };
      this._lastDecision = early;
      return early;
    }

    try {
      const now = Number.isFinite(opts.now) ? opts.now : this._clock();
      const taskKey = opts.taskKey || this.getTaskKey();
      const access = this.getAccess({ now });

      const decision = this.counter.beginOrContinue(taskKey, {
        now,
        unlimited: access.unlimited === true,
      });

      const result = {
        allow: decision.allowed || !this.isEnforced(),
        deep: true,
        metered: decision.charged === true,
        action: decision.action,
        reason: decision.reason,
        status: decision.status,
        unlimited: access.unlimited === true,
        wouldBlock: decision.allowed === false,
      };

      if (decision.allowed === false) {
        result.notice = this.buildWallNotice(decision.status);
        result.denyReason = this.isEnforced() ? "free_deep_task_quota_exhausted" : "observed_would_block";
        logger.info?.(
          `[EntitlementGate] ${this.mode.toUpperCase()} block ${toolName} — ${decision.reason} (used ${decision.status?.used}/${decision.status?.limit})`,
        );
      } else if (decision.charged && this.isEnforced()) {
        logger.info?.(
          `[EntitlementGate] charged ${decision.action} for ${toolName} — ${decision.status?.used}/${decision.status?.limit}`,
        );
      }

      // A freshly created unit (actions === 1) means YOY actually acted on this
      // machine — the anti-abuse proof the referral system waits for. Reuse of
      // an existing unit must NOT fire again.
      if (decision.allowed !== false && decision.unit && decision.unit.actions === 1) {
        this.noteDeepTaskCompleted({ now, taskKey });
      }

      this._lastDecision = result;
      return result;
    } catch (e) {
      logger.warn?.(`[EntitlementGate] checkTool failed (fail-open): ${e.message}`);
      return { allow: true, deep: true, metered: false, action: "fail_open", reason: e.message };
    }
  }

  /** Refund the current (or given) task — our error, our cost. */
  refund(taskKey, reason = "yoy_error", opts = {}) {
    try {
      return this.counter.refund(taskKey || this.getTaskKey(), reason, opts);
    } catch (e) {
      logger.warn?.(`[EntitlementGate] refund failed: ${e.message}`);
      return { refunded: 0, used: 0 };
    }
  }

  /** Close the current task so the next action starts a new unit. */
  endTask(taskKey, opts = {}) {
    try {
      return this.counter.endTask(taskKey || this.getTaskKey(), opts);
    } catch (e) {
      logger.warn?.(`[EntitlementGate] endTask failed: ${e.message}`);
      return null;
    }
  }

  /**
   * Refund a task that a cap stopped before it could finish.
   *
   * `refund()` cannot reach a cap-closed unit (it only touches open units), so
   * without this the Bible §4 promise "failed task auto-refunds" was literally
   * unkeepable once the 20-minute cap fired.
   */
  refundCapped(taskKey, reason = "task_timeout", opts = {}) {
    try {
      return this.counter.refundCapped(taskKey || this.getTaskKey(), reason, opts);
    } catch (e) {
      logger.warn?.(`[EntitlementGate] refundCapped failed: ${e.message}`);
      return { refunded: 0, used: 0 };
    }
  }

  /**
   * W150 — stop any task that has already overrun a cap, without waiting for
   * the next task to arrive. The renderer meter reads `getCapNotice()` through
   * `getMeter()`, and `getCapNotice()` only reports units that are ALREADY
   * closed — so without a sweeper an overrunning task was invisible until the
   * user happened to start another one (Bible §5: never silent).
   *
   * Fail-open: a sweeper that throws must never break the caller's tick.
   */
  enforceCaps(now) {
    const empty = { closed: [], count: 0, notice: null };
    try {
      return this.counter && typeof this.counter.enforceCaps === "function" ? this.counter.enforceCaps(now) : empty;
    } catch (e) {
      logger.warn?.(`[EntitlementGate] enforceCaps failed: ${e.message}`);
      return empty;
    }
  }

  /** The user has seen the "cap hit" notice — clear it (Bible §5: never nag). */
  ackCapNotice(now) {
    try {
      return typeof this.counter.ackCapNotice === "function" ? this.counter.ackCapNotice(now) : { acknowledged: 0 };
    } catch (e) {
      logger.warn?.(`[EntitlementGate] ackCapNotice failed: ${e.message}`);
      return { acknowledged: 0 };
    }
  }

  // [u284 seam-1] referral cluster (L313..L903) lifted to ./entitlement-gate-referral.js
  // wired onto EntitlementGate.prototype at the bottom of this file.
  _getPayout() {
    if (this._payout) return this._payout;
    this._payout = new ReferralPayout({
      counter: this.counter,
      stripe: this.stripe,
      clock: this._clock,
    });
    return this._payout;
  }

  /** Plan lookup that never throws — unknown plans behave like free. */
  _planSafe() {
    try {
      const am = this.accountManager;
      if (am && typeof am.getTier === "function") return am.getTier();
      if (am && typeof am.getPlan === "function") return am.getPlan();
    } catch (e) {
      /* fail-open: a broken account manager must not block a reward */
    }
    return "free";
  }

  /** Referral / promo days. Free: extends the unlimited window. */
  addBonusDays(days, now) {
    try {
      return this.counter.addBonusDays(days, now);
    } catch (e) {
      logger.warn?.(`[EntitlementGate] addBonusDays failed: ${e.message}`);
      return 0;
    }
  }

  /**
   * Start the Pro trial — Bible §5 choice (b). Makes the button real instead of
   * a dead click (a dead click at the wall is the "silent product" failure the
   * Bible forbids outright).
   *
   * Machine-bound, one-time, and never touches subscription/billing state.
   * @param {{now?: number}} [opts]
   */
  /**
   * W351 (Boss 2026-11-09 launch decision): the 14-day PRO trial is granted
   * only to an account whose email is verified. The free tier stays anonymous.
   * Resolution order:
   *   1. explicit accountManager.isEmailVerified() capability (preferred)
   *   2. client.user.email_confirmed_at present
   *   3. thin/headless stub with NO identity info at all -> legacy allow
   *      (we cannot resolve identity, so we do not invent a refusal)
   * A broken account object (throws on access) must REFUSE, never grant.
   * @returns {boolean|null} true=verified, false=not verified, null=unknown host shape
   */
  _emailVerified() {
    const am = this.accountManager;
    if (!am) return null;
    try {
      if (typeof am.isEmailVerified === "function") {
        return !!am.isEmailVerified();
      }
      const client = am.client;
      if (client && client.user) {
        const u = client.user;
        if (typeof u.email_confirmed_at === "string" || u.email_confirmed_at instanceof Date) {
          return true;
        }
        return false;
      }
      if (client && ("isLoggedIn" in am) && am.isLoggedIn === false) {
        return false; // anonymous machine: signed out -> not verified
      }
      if ("isLoggedIn" in am && am.isLoggedIn === false) {
        return false; // anonymous machine: signed out -> not verified
      }
      return null; // thin stub: no identity info -> legacy allow
    } catch (e) {
      logger.debug?.(`[EntitlementGate] email verification lookup failed: ${e.message}`);
      return false; // broken account -> refuse (never grant on our own bug)
    }
  }

  startTrial(opts = {}) {
    const now = Number.isFinite(opts.now) ? opts.now : this._clock();
    // EARLY ACCESS: there is no Pro to trial yet — refuse instead of arming a
    // clock that would expire into a paywall that does not exist.
    if (this.isEarlyAccess()) {
      logger.info?.("[EntitlementGate] startTrial refused: early access");
      return { success: false, reason: "early_access_no_trials", started: false, until: null };
    }
    try {
      if (this._tier() === "pro") {
        return { success: true, alreadyPro: true, started: false, until: null };
      }
      const emailVerified = this._emailVerified();
      if (emailVerified === false) {
        logger.info?.("[EntitlementGate] trial refused: email not verified (W351)");
        return {
          success: false,
          reason: "email_verification_required",
          needsVerification: true,
          started: false,
          until: null,
        };
      }
      // W351 (Boss 2026-11-09): the email-gated machine trial is the 14-day
      // PRO trial (FULL_TRIAL_DAYS). PROMO_TRIAL_DAYS (30) remains the Stripe
      // checkout trial_period_days term — different surface, unchanged.
      const res =
        this.counter && typeof this.counter.startPromoTrial === "function"
          ? this.counter.startPromoTrial(FULL_TRIAL_DAYS, now)
          : { started: false, alreadyStarted: false, until: null, days: 0 };
      logger.info?.(`[EntitlementGate] Pro trial ${res.started ? "started" : "already armed"} until ${res.until}`);
      return {
        success: true,
        alreadyPro: false,
        started: !!res.started,
        alreadyStarted: !!res.alreadyStarted,
        days: res.days || 0,
        until: res.until || null,
        access: this.getAccess({ now }),
      };
    } catch (e) {
      logger.warn?.(`[EntitlementGate] startTrial failed: ${e.message}`);
      return { success: false, reason: e.message, started: false, until: null };
    }
  }

  /** Compact payload for the renderer meter ("今日 3/5"). */
  getMeter() {
    // EARLY ACCESS: no meter, no quota, no wall — nothing to count, nothing to sell.
    if (this.isEarlyAccess()) {
      return {
        visible: false,
        used: 0,
        limit: FREE_DAILY_DEEP_TASK_LIMIT,
        remaining: FREE_DAILY_DEEP_TASK_LIMIT,
        label: "Early Access",
        warn: false,
        exhausted: false,
        capNotice: null,
        mode: this.mode,
        earlyAccess: true,
      };
    }
    const a = this.getAccess();
    // A cap-stopped task must be visible, not a silent quota loss (Bible §5).
    let capNotice = null;
    try {
      if (typeof this.counter.getCapNotice === "function") {
        capNotice = this.counter.getCapNotice();
      }
    } catch (e) {
      // Bible §5 (same convention as enforceCaps above): the meter is the one
      // surface where a cap-stopped task is shown — a swallowed crash here
      // would silently hide the quota wall from the user.
      logger.warn?.(`[EntitlementGate] getCapNotice failed: ${e.message}`);
      capNotice = null;
    }
    return {
      visible: a.unlimited !== true,
      used: a.used,
      limit: a.limit,
      remaining: a.remaining,
      label: a.label,
      warn: a.remaining === 1,
      exhausted: a.remaining === 0,
      capNotice,
      mode: this.mode,
    };
  }

  /**
   * Display-only context for the self-promote placements (Launch Bible §7).
   *
   * WHY: W91 shipped entitlement-nudge.js fully tested but never booted, and
   * with no main-side context it could only ever paint its generic fallback.
   * Placements 2 (after a successful task), 3 (3 days before the free window
   * closes) and 4 (right after a referral award) need REAL timestamps - they
   * are assembled here, in main, and shipped to the renderer as raw data.
   *
   * DISPLAY ONLY: no price, no quota rule and no trial length is decided here.
   * The free-window end comes from the SAME canonical helper the gate bills
   * from (entitlements.computeTrialEnd), so the countdown the user sees can
   * never disagree with the clock that actually gates work.
   *
   * @param {{now?:number, justCompletedTask?:boolean}} [opts]
   * @returns {object} context (never throws - fail-soft)
   */
  getNudgeContext(opts = {}) {
    const now = Number.isFinite(opts.now) ? opts.now : this._clock();
    // EARLY ACCESS: an all-null context — selectPlacement() can pick nothing,
    // so no promo banner of any kind renders during the free period.
    if (this.isEarlyAccess()) {
      return {
        plan: "free",
        earlyAccess: true,
        freeEndsAt: null,
        trialEndsAt: null,
        referralAwardedAt: null,
        referralCode: null,
        tasksCompletedToday: 0,
        justCompletedTask: false,
        unlimited: true,
        now,
      };
    }
    try {
      const status = this.counter.getStatus(now);
      const access = this.getAccess({ now });

      // Canonical free window: machine-bound 14 days + any bonus days.
      let freeEndsAt = null;
      try {
        if (status?.trialStartedAt) {
          freeEndsAt = computeTrialEnd(status.trialStartedAt, status.bonusDays || 0).toISOString();
        }
      } catch (e) {
        logger.warn?.(`[EntitlementGate] getNudgeContext free-window compute failed (fail-soft): ${e.message}`);
        freeEndsAt = null;
      }

      // Placement 4 - the newest award this machine actually received.
      let referralAwardedAt = null;
      let referralCode = null;
      try {
        const referral = this._getReferral();
        if (referral && typeof referral.getLastAwardedAt === "function") {
          referralAwardedAt = referral.getLastAwardedAt();
        }
        if (referral && typeof referral.getStats === "function") {
          const stats = referral.getStats(now);
          referralCode = stats?.code ? stats.code : null;
        }
      } catch (e) {
        logger.warn?.(`[EntitlementGate] getNudgeContext referral context failed (fail-soft): ${e.message}`);
        referralAwardedAt = null;
      }

      return {
        plan: this._tier(),
        freeEndsAt,
        trialEndsAt: access.trialEndsAt || null,
        referralAwardedAt,
        referralCode,
        tasksCompletedToday: Number.isFinite(access.used) ? access.used : 0,
        justCompletedTask: opts.justCompletedTask === true,
        unlimited: access.unlimited === true,
        now,
      };
    } catch (e) {
      logger.warn?.(`[EntitlementGate] getNudgeContext failed (fail-soft): ${e.message}`);
      return {
        plan: "free",
        freeEndsAt: null,
        trialEndsAt: null,
        referralAwardedAt: null,
        referralCode: null,
        tasksCompletedToday: 0,
        justCompletedTask: false,
        unlimited: false,
        now,
        error: e.message,
      };
    }
  }

  /**
   * THE WALL (Launch Bible §5). YOY never goes silent: it explains the limit,
   * offers to teach the manual path, and offers the two upgrade routes.
   */
  buildWallNotice(status) {
    const used = status?.used ?? 0;
    const limit = status?.limit ?? FREE_DAILY_DEEP_TASK_LIMIT;
    const resetAt = status?.resetAt || null;
    const options =
      typeof this.counter.wallOptions === "function"
        ? this.counter.wallOptions()
        : [
            { id: "teach", label: "免費教我手動做" },
            { id: "trial", label: `開 Pro ${PROMO_TRIAL_DAYS} 日免費試用`, requiresCard: true },
            { id: "refer", label: `推薦朋友，即刻 +${FULL_TRIAL_DAYS} 日` },
          ];
    const message = [
      `呢個任務要我郁手操作你部電腦，屬 Pro 能力。你今日 ${used}/${limit} 個免費任務用晒。`,
      "",
      "我而家可以：",
      `(a) ${options[0].label} — 我一步步教你，唔收費`,
      `(b) ${options[1].label} — 即刻解鎖，無限任務`,
      `(c) ${options[2].label} — 額外 ${FULL_TRIAL_DAYS} 日全能力`,
      "",
      resetAt ? `免費額度會喺 ${resetAt} 重置。` : "",
    ]
      .filter(Boolean)
      .join("\n");

    return {
      type: "deep_task_wall",
      used,
      limit,
      resetAt,
      options,
      message,
      // The AI must relay `message` to the user — never return an empty reply.
      mustRespond: true,
    };
  }
}

const { EntitlementGateReferralMethods } = require("./entitlement-gate-referral.js");
for (const _k of Object.getOwnPropertyNames(EntitlementGateReferralMethods.prototype)) {
  if (_k !== "constructor") {
    Object.defineProperty(EntitlementGate.prototype, _k,
      Object.getOwnPropertyDescriptor(EntitlementGateReferralMethods.prototype, _k));
  }
}

module.exports = { EntitlementGate };
