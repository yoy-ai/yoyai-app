/**
 * YOY Developer: Entitlement Gate — referral cluster (u284 seam-1)
 *
 * Lifted from src/account/entitlement-gate.js L313..L903 (lineage base
 * aaee906fef; zone integrity now owned by the r150 G2 sha256 pin). Pure
 * mixin: methods are copied onto EntitlementGate.prototype by the host, so
 * `this` and the ledger stay shared.
 *
 * The zone is pinned by hash: edit here, sync r150's pin values, never lift
 * lines back by hand.
 */
const { isDeepTaskTool } = require("./deep-task-classifier.js");
const {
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

class EntitlementGateReferralMethods {
  /**
   * Lazily build the referral manager, bound to this gate's ledger so a bonus
   * always lands in the same store the meter reads from.
   */
  _getReferral() {
    if (this._referral === undefined) {
      try {
        const { ReferralManager } = require("./referral-manager.js");
        // Attach the cloud mirror so awards survive a reinstall (Bible 7).
        // ReferralManager._pushToSync is fire-and-forget with a catch, so an
        // absent or offline Supabase can never delay or fail an award.
        const store = this._getPricingStore();
        // The mirror must never be able to disable referrals (Bible 9.6):
        // acquiring the adapter gets its own guard, so a broken PricingStore
        // degrades to local-only instead of nulling out the whole layer.
        let sync = null;
        try {
          if (store && typeof store.toSyncAdapter === "function") {
            sync = store.toSyncAdapter();
          }
        } catch (e) {
          logger.warn?.(`[EntitlementGate] pricing sync adapter unavailable (local-only): ${e.message}`);
          sync = null;
        }
        this._referral = new ReferralManager({ clock: this._clock, sync });
      } catch (e) {
        logger.warn?.(`[EntitlementGate] referral unavailable: ${e.message}`);
        this._referral = null;
      }
    }
    return this._bindReferralPayout(this._referral);
  }

  /**
   * Cloud mirror for the pricing / trial / referral schema. Lazy and
   * fail-open: without YOY_SUPABASE_SERVICE_KEY the store reports
   * local-only and every call is a no-op, so behaviour is unchanged.
   * NEVER awaited on the tool path - ReferralManager pushes
   * fire-and-forget exactly so a cloud outage cannot slow a task down.
   */
  _getPricingStore() {
    if (this._pricingStore !== undefined) return this._pricingStore;
    try {
      const { PricingStore } = require("./pricing-store.js");
      this._pricingStore = new PricingStore({
        clock: this._clock,
        machineId: this._machineIdSafe(),
      });
      const status =
        typeof this._pricingStore.getStatus === "function"
          ? this._pricingStore.getStatus()
          : { enabled: false, todo: [] };
      if (!status.enabled) {
        for (const item of status.todo || []) {
          logger.info?.(`[EntitlementGate] pricing mirror: ${item}`);
        }
      }
    } catch (e) {
      logger.warn?.(`[EntitlementGate] pricing store unavailable: ${e.message}`);
      this._pricingStore = null;
    }
    return this._pricingStore;
  }

  /**
   * Ops-facing state: is the cloud mirror live, and if not, which
   * credential is missing? A missing key is pending work, never an error.
   */
  getPricingStatus() {
    const store = this._getPricingStore();
    if (!store) {
      return { enabled: false, todo: ["pricing store module unavailable"] };
    }
    try {
      return store.getStatus();
    } catch (e) {
      return { enabled: false, todo: [e.message] };
    }
  }

  /**
   * A bonus is only real if it lands in the ledger this gate reads from.
   * Injected managers (tests, future cloud implementation) must therefore be
   * re-bound here — otherwise a referral could "succeed" and pay nobody.
   * Idempotent, and chains any pre-existing hook instead of dropping it.
   */
  _bindReferralPayout(referral) {
    if (!referral || referral.__gateBound === true) return referral;
    const existing = typeof referral.onBonus === "function" ? referral.onBonus : null;
    referral.onBonus = (days) => {
      try {
        this.counter.addBonusDays(days);
      } catch (e) {
        logger.warn?.(`[EntitlementGate] referral bonus payout failed: ${e.message}`);
      }
      if (existing) {
        try {
          existing(days);
        } catch (e) {
          logger.warn?.(`[EntitlementGate] referral bonus hook failed: ${e.message}`);
        }
      }
    };
    referral.__gateBound = true;
    return referral;
  }

  /**
   * Called when a deep task has genuinely run on this machine. Drives the
   * referee-side welcome bonus exactly once (Launch Bible v2.0 §6).
   * @returns {{awarded:boolean, days:number, referrerCode:string|null}|null}
   */
  noteDeepTaskCompleted(opts = {}) {
    // §10 measurement runs FIRST and independently of the referral layer.
    // Previously the referral lookup came first and `if (!referral) return`
    // short-circuited the whole method, so on any machine where referrals were
    // disabled or unavailable the activation evidence was silently never
    // written — the gate stayed "unmeasured" with no log line anywhere.
    this._stampFirstDeepTaskOnce(opts);
    try {
      const referral = this._getReferral();
      if (!referral) return null;
      const claim = referral.claimWelcomeBonus({ now: opts.now });
      if (claim.awarded) {
        logger.info?.(`[EntitlementGate] referral welcome bonus +${claim.days}d applied`);
        // W144 (§6/§9.1): the friend's own +14 days used to be paid in total
        // silence — only the referrer was ever told. Fire-and-forget on
        // purpose: notifyWelcomeBonus() persists the in-app card before its
        // first await, so the card is already on disk when this returns and the
        // paid task path never waits on a network channel.
        try {
          const pending = this._notifyWelcomeBonus(claim, opts);
          if (pending && typeof pending.catch === "function")
            pending.catch((e) => {
              logger.debug?.(`[EntitlementGate] welcome notification dispatch failed: ${e?.message}`);
            });
        } catch (e) {
          logger.warn?.(`[EntitlementGate] welcome notification dispatch failed: ${e.message}`);
        }
      }
      return claim;
    } catch (e) {
      logger.warn?.(`[EntitlementGate] noteDeepTaskCompleted failed: ${e.message}`);
      return null;
    }
  }

  /**
   * Lazily resolve the §10 activation stamp writer.
   *
   * Reuses THIS gate's PricingStore client (one credential resolution for the
   * whole pricing layer) and returns null when nothing usable exists. Never
   * throws: measurement must never take down the task the user paid for.
   */
  _getActivationStamp() {
    if (this._activationStamp !== undefined) return this._activationStamp;
    try {
      const source = require("./activation-funnel-source.js");
      const store = this._getPricingStore();
      const client = store && typeof store.getClient === "function" ? store.getClient() : null;
      this._activationStamp = { source, client: client || null };
    } catch (e) {
      logger.warn?.(`[EntitlementGate] activation stamp unavailable: ${e.message}`);
      this._activationStamp = null;
    }
    return this._activationStamp;
  }

  /**
   * Stamp this machine's FIRST Deep Task — write-once, fire-and-forget.
   *
   * Why write-once: the SQL RPC keeps the EARLIEST timestamp (COALESCE), so a
   * retry can never move activation later and inflate the §10 rate. Why
   * fire-and-forget: the stamp is telemetry; awaiting it would put a network
   * round-trip in front of a tool call the user already paid for. Why the
   * one-shot flag: one attempt per process is enough — the write is idempotent
   * and credentials do not appear mid-process.
   *
   * Failure here is deliberately quiet-but-not-silent: a missing key logs
   * its notice once, an absent client is a normal local-only state, and
   * neither ever changes the Deep Task outcome.
   *
   * @returns {Promise<object>|null} the stamp promise, or null when skipped
   */
  _stampFirstDeepTaskOnce(opts = {}) {
    if (this._stampedFirstDeepTask) return null;
    this._stampedFirstDeepTask = true;
    try {
      const writer = this._getActivationStamp();
      if (!writer || typeof writer.source?.stampFirstDeepTask !== "function") {
        return null;
      }
      const pending = writer.source.stampFirstDeepTask({
        client: writer.client,
        now: opts.now,
      });
      if (pending && typeof pending.then === "function") {
        pending
          .then((res) => {
            if (res?.ok) {
              logger.info?.(`[EntitlementGate] §10 activated at ${res.stampedAt}`);
            } else if (res?.todo) {
              logger.debug?.(`[EntitlementGate] §10 stamp deferred — ${res.todo}`);
            }
          })
          .catch((e) => {
            logger.debug?.(`[EntitlementGate] first-deep-task stamp failed: ${e?.message}`);
          });
      }
      return pending;
    } catch (e) {
      logger.warn?.(`[EntitlementGate] §10 stamp failed (task unaffected): ${e.message}`);
      return null;
    }
  }

  /** Share code / link / stats for the referral panel. */
  getReferralStats() {
    try {
      const referral = this._getReferral();
      return referral ? referral.getStats() : null;
    } catch (e) {
      logger.debug?.(`[EntitlementGate] referral stats unavailable: ${e.message}`);
      return null;
    }
  }

  /**
   * Anti-abuse review queue (Bible §6: ">2 per IP per day → manual review").
   *
   * W131 — without this accessor the held rows were unreachable, so the
   * "審核中, 獎賞唔會消失" line the notifier shows could never come true.
   * Read-only; never throws.
   *
   * @param {{includeResolved?:boolean}} [opts]
   * @returns {Array<object>}
   */
  getReferralReviewQueue(opts = {}) {
    try {
      const referral = this._getReferral();
      if (!referral || typeof referral.listBlocked !== "function") return [];
      return referral.listBlocked(opts);
    } catch (e) {
      logger.debug?.(`[EntitlementGate] referral review queue unavailable: ${e.message}`);
      return [];
    }
  }

  /**
   * Release (approve) or dismiss (deny) one held referral award.
   * Every guard except the same-IP hold still runs inside referral-manager,
   * and an approved award pays through the normal award path — so this can
   * never invent a price, a day-count or a milestone.
   *
   * @param {{id?:string, friendCode?:string, decision:"approve"|"deny", now?:number, friendMachineId?:string}} input
   */
  resolveReferralReview(input = {}) {
    try {
      const referral = this._getReferral();
      if (!referral || typeof referral.resolveBlocked !== "function") {
        return { resolved: false, reason: "unavailable" };
      }
      return referral.resolveBlocked({
        ...input,
        selfMachineId: input.selfMachineId || this._machineIdSafe(),
      });
    } catch (e) {
      logger.warn?.(`[EntitlementGate] resolveReferralReview failed: ${e.message}`);
      return { resolved: false, reason: e.message };
    }
  }

  /** Lock in the code the friend arrived with (from the share link). */
  attributeReferral(code, opts = {}) {
    try {
      const referral = this._getReferral();
      if (!referral) return { ok: false, reason: "unavailable" };
      // The friend is on a DIFFERENT machine — this gate only knows its own id,
      // so it must never pass it as the friend's id (that would make every
      // attribution look like a self-referral).
      return referral.attributeIncoming({
        code,
        selfMachineId: this._machineIdSafe(),
        now: opts.now,
      });
    } catch (e) {
      logger.warn?.(`[EntitlementGate] attributeReferral failed: ${e.message}`);
      return { ok: false, reason: e.message };
    }
  }

  /**
   * Referrer side: a friend finished their first deep task.
   * @param {{friendCode:string, ip?:string, now?:number}} input
   */
  recordReferralCompletion(input = {}) {
    try {
      const referral = this._getReferral();
      if (!referral) return { awarded: false, reason: "unavailable" };
      return referral.recordFriendCompletion({
        ...input,
        selfMachineId: input.selfMachineId || this._machineIdSafe(),
      });
    } catch (e) {
      logger.warn?.(`[EntitlementGate] recordReferralCompletion failed: ${e.message}`);
      return { awarded: false, reason: e.message };
    }
  }

  /**
   * Settle a referral award in the right currency of reward (Bible §6):
   * Free -> +14 days, Pro -> $29 Stripe one-off credit (never subscription).
   *
   * Additive by design: `referral-manager` stays plan-blind and independent of
   * billing (Bible §9.6). Days are already paid by `_bindReferralPayout` above,
   * so the default is `daysAlreadyPaid: true` — this layer adds the Pro credit
   * and produces the honest, never-silent notice the UI shows.
   *
   * @param {object} [completion] result of recordReferralCompletion()
   * @param {object} [ctx]
   * @returns {Promise<object>} settlement record
   */
  async settleReferralAward(completion = {}, ctx = {}) {
    try {
      const payout = this._getPayout();
      const settlement = await payout.settle(completion, {
        plan: ctx.plan || this._planSafe(),
        daysAlreadyPaid: ctx.daysAlreadyPaid !== false,
        customerId: ctx.customerId || null,
        friendCode: completion?.friendCode || ctx.friendCode || null,
        now: ctx.now,
        trialEndsAt: ctx.trialEndsAt,
        bonusUntil: ctx.bonusUntil,
        promoTrialUntil: ctx.promoTrialUntil,
        creditCents: ctx.creditCents,
        currency: ctx.currency,
      });
      // Bible §6: "award fires → both +14 days → YOY notifies A personally".
      // The card is the only user-visible proof the reward landed, so it runs for
      // EVERY settlement outcome (paid, held for review, capped) — never silent,
      // but never allowed to change the settlement itself.
      // W125 — record the truth about the rung BEFORE anyone renders it.
      // `claimedMilestones` is written at award time, before the payout layer
      // has said whether the month/lifetime value actually landed. This receipt
      // is the only place that answer is kept, and it must exist even if the
      // notification channel below is dead. Fail-soft by contract: a receipt can
      // never change a settlement.
      this._recordMilestoneClaim(completion, settlement, ctx);
      settlement.notification = await this._notifyReferralAward(completion, settlement, ctx);
      return settlement;
    } catch (e) {
      logger.warn?.(`[EntitlementGate] settleReferralAward failed: ${e.message}`);
      return {
        settled: false,
        reason: e.message,
        notice: "Referral reward is being retried — nothing is lost.",
      };
    }
  }

  /** Display-only quote so the UI promises the right reward up front. */
  quoteReferralAward(ctx = {}) {
    try {
      return this._getPayout().quote({
        plan: ctx.plan || this._planSafe(),
        trialEndsAt: ctx.trialEndsAt,
        bonusUntil: ctx.bonusUntil,
        promoTrialUntil: ctx.promoTrialUntil,
        creditCents: ctx.creditCents,
        currency: ctx.currency,
      });
    } catch (e) {
      logger.warn?.(`[EntitlementGate] quoteReferralAward failed: ${e.message}`);
      return {
        kind: "days",
        days: 14,
        creditCents: 0,
        currency: "",
        reason: "free_honeymoon",
        label: "+14 days",
      };
    }
  }

  /**
   * Deliver the personal "your friend finished their first task" card.
   * Swallows every failure on purpose: days/money are already paid, and a broken
   * channel must never roll back a reward or break billing (Bible §9.6).
   *
   * @returns {Promise<object|null>} notification result, or null if undeliverable
   */
  async _notifyReferralAward(completion, settlement, ctx = {}) {
    try {
      const notifier = this._getNotifier();
      if (!notifier) return null;
      return await notifier.notifyAward(completion, settlement, {
        plan: ctx.plan || this._planSafe(),
        customerId: ctx.customerId || null,
      });
    } catch (e) {
      logger.warn?.(`[EntitlementGate] referral notification failed: ${e.message}`);
      return null;
    }
  }

  /**
   * Deliver the friend's own "your bonus landed" card (W144, Bible §6).
   *
   * Swallows every failure: the days are already granted, and a broken channel
   * must never roll back a reward or touch billing (Bible §9.6).
   *
   * @returns {Promise<object|null>} notification result, or null if undeliverable
   */
  async _notifyWelcomeBonus(claim, ctx = {}) {
    try {
      const notifier = this._getNotifier();
      if (!notifier || typeof notifier.notifyWelcomeBonus !== "function") return null;
      return await notifier.notifyWelcomeBonus(claim, {
        plan: ctx.plan || this._planSafe(),
      });
    } catch (e) {
      logger.warn?.(`[EntitlementGate] welcome notification failed: ${e.message}`);
      return null;
    }
  }

  /** Lazy notifier. `notifier: null` explicitly disables notifications. */
  _getNotifier() {
    if (this._notifier === null) return null;
    if (this._notifier) return this._notifier;
    this._notifier = new ReferralNotifier({
      clock: this._clock,
      transports: this.notifyTransports || {},
    });
    return this._notifier;
  }

  /** Pending in-app referral cards, newest first (referral panel). */
  listReferralNotifications(opts = {}) {
    try {
      const notifier = this._getNotifier();
      return notifier ? notifier.list(opts) : [];
    } catch (e) {
      logger.debug?.(`[EntitlementGate] referral notifications unavailable: ${e.message}`);
      return [];
    }
  }

  /** Mark cards read — clears the badge without hiding history. */
  markReferralNotificationsSeen(ids) {
    try {
      const notifier = this._getNotifier();
      if (!notifier) return 0;
      return ids === undefined ? notifier.markAllSeen() : notifier.markSeen(ids);
    } catch (e) {
      logger.warn?.(`[EntitlementGate] markReferralNotificationsSeen failed: ${e.message}`);
      return 0;
    }
  }

  /**
   * W125 — milestone claim receipts (lazy, optional).
   * `milestoneClaims: null` explicitly disables the ledger.
   */
  _getMilestoneClaims() {
    if (this._milestoneClaims === null) return null;
    if (this._milestoneClaims) return this._milestoneClaims;
    try {
      const { getSharedLedger } = require("./referral-milestone-claims.js");
      this._milestoneClaims = getSharedLedger(this.milestoneClaimsOpts || {});
    } catch (e) {
      logger.warn?.(`[EntitlementGate] milestone claim ledger unavailable: ${e.message}`);
      return null;
    }
    return this._milestoneClaims;
  }

  /**
   * Write the promise, then the truth. Called on every settlement outcome.
   * Never allowed to change the settlement or throw (Bible §9.6).
   */
  _recordMilestoneClaim(completion, settlement, ctx = {}) {
    try {
      const ledger = this._getMilestoneClaims();
      if (!ledger) return null;
      const milestone = completion?.milestone;
      if (!milestone || !Number.isFinite(milestone.count)) return null;
      ledger.recordClaim({
        count: milestone.count,
        label: milestone.label,
        days: Number.isFinite(milestone.days) ? milestone.days : null,
        months: Number.isFinite(milestone.months) ? milestone.months : null,
        lifetime: milestone.lifetime === true,
        friendCode: completion.friendCode || null,
        totalAwards: completion.totalAwards,
        at: ctx.now,
      });
      return ledger.settleFromSettlement(milestone.count, settlement, { at: ctx.now });
    } catch (e) {
      logger.warn?.(`[EntitlementGate] milestone claim receipt failed: ${e.message}`);
      return null;
    }
  }

  /**
   * Receipts for the celebration panel. Also reconciles the manager's already
   * burned `claimedMilestones` against the ledger, so a rung claimed before this
   * layer existed becomes an explicit, spoken orphan instead of a silent
   * "已發放" that was never paid.
   */
  getReferralMilestoneClaims(opts = {}) {
    try {
      const ledger = this._getMilestoneClaims();
      if (!ledger) {
        return {
          success: false,
          reason: "unavailable",
          claims: [],
          summary: { total: 0, delivered: 0, pending: 0, undelivered: 0 },
          spoken: ["里程碑發放紀錄暫時讀唔到 — 但推薦照樣計數，你嘅獎賞紀錄冇受影響。"],
        };
      }
      try {
        const stats = this.getReferralStats();
        if (stats && Array.isArray(stats.claimedMilestones)) {
          ledger.reconcile(stats.claimedMilestones, { at: opts.now });
        }
      } catch (e) {
        logger.debug?.(`[EntitlementGate] milestone reconcile skipped: ${e.message}`);
      }
      return ledger.getPanel(opts);
    } catch (e) {
      logger.warn?.(`[EntitlementGate] getReferralMilestoneClaims failed: ${e.message}`);
      return {
        success: false,
        reason: e.message,
        claims: [],
        summary: { total: 0, delivered: 0, pending: 0, undelivered: 0 },
        spoken: ["里程碑發放紀錄暫時讀唔到 — 但推薦照樣計數。"],
      };
    }
  }

  /**
   * W143 — the referral re-grant queue, READ-ONLY half (Bible §6 / §9.1).
   *
   * An undelivered milestone rung used to be a red line in a settings panel that
   * nothing ever acted on: the award evaporated and the user was never told.
   * This exposes what the retry queue WOULD do — which rungs are safe to replay,
   * which must go to a human, and what to say to the user — so the promise is
   * visible even before the replay sink is wired.
   *
   * Deliberately constructed with NO regrant sink: nothing reachable from here
   * can move money. Until the payout seam has human sign-off, every safe rung
   * reports `blocked` with a spoken next step rather than silently replaying.
   */
  getReferralMilestoneRegrantPlan(opts = {}) {
    try {
      const ledger = this._getMilestoneClaims();
      const queue = new MilestoneRegrantQueue({
        dir: opts.dir,
        ledger: ledger || null,
        clock: this._clock,
        // OPEN WIRING (unlanded): supply ({count, claim}) => this._getPayout().settle(...)
        // only after the replay path is signed off. No sink == no money moves.
      });
      const plan = queue.plan(opts);
      const c = regrantCopy();
      const spoken = [];
      if (plan.counts.blocked) spoken.push(c.blocked);
      if (plan.counts.needsHuman) spoken.push(c.needsHuman);
      if (plan.counts.exhausted) spoken.push(c.exhausted);
      if (plan.counts.retryable) spoken.push(c.retryable);
      if (plan.counts.terminal === plan.counts.total && plan.counts.total > 0) {
        spoken.push(c.terminal);
      }
      return { success: true, counts: plan.counts, todos: plan.todos, spoken };
    } catch (e) {
      logger.warn?.(`[EntitlementGate] getReferralMilestoneRegrantPlan failed: ${e.message}`);
      return {
        success: false,
        reason: e.message,
        counts: {
          total: 0,
          retryable: 0,
          due: 0,
          needsHuman: 0,
          blocked: 0,
          exhausted: 0,
          terminal: 0,
        },
        todos: [],
        spoken: ["重試紀錄暫時讀唔到 — 但獎賞紀錄冇受影響，你唔會蝕。"],
      };
    }
  }
}

module.exports = { EntitlementGateReferralMethods };
