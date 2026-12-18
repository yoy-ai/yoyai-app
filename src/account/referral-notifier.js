/**
 * YOY Developer: Referral Notifier
 *
 * Workstream 8 (Notifications — Launch Bible §8) — the delivery half of the
 * referral award. §6 promises one very specific human moment:
 *
 *     "B completes FIRST Deep Task → award fires → both +14 days →
 *      YOY notifies A personally"
 *
 * `referral-manager.recordFriendCompletion()` decides *whether* to pay.
 * `referral-payout.settle()` decides *in what currency* (Free → days,
 * Pro → $29 Stripe credit). Neither of them ever talks to a human. This module
 * is the only place a referrer is actually told, and it is deliberately the
 * dumbest layer in the chain:
 *
 *   - DISPLAY ONLY. It invents no pricing and no reward. Days come from
 *     `settlement.days`, money comes from `settlement.creditCents/currency`.
 *     If the payout layer did not say it, this layer must not say it either —
 *     the same rule the wall UI follows.
 *   - NEVER SILENT (Bible §9.1). Every settlement outcome yields a message:
 *     paid, milestone, held-for-review, yearly-cap. A refusal that
 *     says nothing is the one failure mode the Bible forbids outright.
 *   - LOCAL-FIRST. The in-app notification is persisted to disk BEFORE any
 *     network channel is attempted, so a dead SMTP key can never swallow a
 *     reward the user already earned. Email/Telegram are best-effort and
 *     report as "pending_transport" via credentialTodo() instead of throwing.
 *   - INDEPENDENT OF BILLING (Bible §9.6). Optional everywhere it is used: if
 *     this module fails, the award still stands untouched.
 *
 * All user-facing copy is Traditional Chinese (Cantonese), matching the wall
 * and the W91 nudge. Logs and comments stay English like the rest of `src/`.
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const logger = require("../runtime/logger.js");
// batch156: shared atomic-write util (unique scratch + bounded atomic land)
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write.js");
const { REFERRAL_BONUS_DAYS, REFERRAL_YEARLY_CAP } = require("./entitlements.js");

const STATE_VERSION = 1;
const FILE_NAME = "referral-notifications.json";

/** Bounded outbox — a notification log must never grow without limit. */
const MAX_OUTBOX = 100;

/**
 * The wall's own action vocabulary (W90/W91). Every CTA this module emits must
 * be one of these three ids, so a click can never be a dead click.
 */
const CTA_ACTIONS = Object.freeze(["teach", "trial", "refer"]);

const CURRENCY_SYMBOLS = Object.freeze({
  AUD: "$",
  USD: "$",
  NZD: "$",
  CAD: "$",
  SGD: "$",
  GBP: "\u00a3",
  EUR: "\u20ac",
});

/** Transport names are fixed; adapters are injected by the main process. */
const CHANNEL_IN_APP = "in_app";
const CHANNEL_EMAIL = "email";
const CHANNEL_TELEGRAM = "telegram";

// Single owner for channel env names + readiness predicates: referral-transports.js.
const { EMAIL_ENV, TELEGRAM_ENV, canSendEmail, canSendTelegram, credentialTodo } = require("./referral-transports.js");

// Single owner for userData/OS app-data resolution: machine-identity.js (this
// file held the 4th drifted copy of that ladder; debt beat 2026-11-13).
const { resolveAppDataDir } = require("./machine-identity.js");

// --------------------------------------------------------------------- helpers

function _emptyState(now) {
  return {
    version: STATE_VERSION,
    notifications: [],
    lastUpdatedAt: new Date(now).toISOString(),
  };
}

/**
 * "$29" for whole amounts, "$29.50" otherwise. Never invents a currency: an
 * unknown code is printed as `CODE 29` rather than guessed into a symbol.
 */
function formatCredit(cents, currency) {
  const n = Number.isFinite(cents) ? Math.round(cents) : 0;
  const code = String(currency || "AUD").toUpperCase();
  const amount = n % 100 === 0 ? String(n / 100) : (n / 100).toFixed(2);
  const symbol = CURRENCY_SYMBOLS[code];
  return symbol ? `${symbol}${amount}` : `${code} ${amount}`;
}

function _validAction(action) {
  return CTA_ACTIONS.includes(action) ? action : "refer";
}

/**
 * Honest message for an award that did NOT settle. Bible §9.1: the product may
 * refuse, but it may never go quiet. A celebration card is never emitted here.
 */
function _blockedCopy(completion = {}, settlement = {}) {
  const reason = settlement.reason || completion.reason || "unknown";
  if (reason === "manual_review") {
    return {
      kind: "held_for_review",
      tone: "neutral",
      title: "推薦獎賞審核中",
      body: "呢個推薦需要人手審核，我哋會盡快處理。你嘅獎賞唔會消失。",
      ctaLabel: "睇下推薦進度",
      ctaAction: "refer",
    };
  }
  if (reason === "yearly_cap") {
    return {
      kind: "yearly_cap",
      tone: "info",
      title: "今年推薦上限已滿",
      body: `你今年 ${REFERRAL_YEARLY_CAP} 個推薦獎賞已經全部收到，下年一月會重新計算。多謝你介紹 YOY。`,
      ctaLabel: "睇下 Pro",
      ctaAction: "trial",
    };
  }
  return {
    kind: "pending",
    tone: "neutral",
    title: "推薦獎賞處理中",
    body: "我哋處理緊呢個推薦，有結果會即刻通知你，獎賞唔會消失。",
    ctaLabel: "睇下推薦進度",
    ctaAction: "refer",
  };
}

/**
 * Pure copy builder. No IO, no side effects — the whole card for one award,
 * derived strictly from what the payout layer reported.
 *
 * @param {object} input
 * @param {object} [input.completion]  result of recordFriendCompletion()
 * @param {object} [input.settlement]  result of referralPayout.settle()
 * @returns {object} card, or `{skip:true}` when this award was already told
 */
function buildAwardCopy(input = {}) {
  const completion = input.completion || {};
  const settlement = input.settlement || {};
  const friendCode = completion.friendCode || settlement.friendCode || null;
  const base = {
    placement: "award",
    friendCode,
    ctaAction: "refer",
  };

  // Already settled / already awarded → the referrer has been told once already.
  // Re-emitting would train the user to ignore the banner.
  if (settlement.reason === "already_settled" || completion.reason === "already_awarded") {
    return { ...base, skip: true, reason: "already_awarded" };
  }

  // Not paid → honest, non-celebratory copy. Never silent.
  if (settlement.settled !== true) {
    return { ...base, ..._blockedCopy(completion, settlement) };
  }

  const milestone = completion.milestone && completion.milestone.bonus === true ? completion.milestone : null;
  const milestoneSuffix = milestone ? ` 同時達成 ${milestone.count} 個推薦 — ${milestone.label}。` : "";

  // Pro path: real money, never days. Amount is the payout layer's number.
  if (settlement.kind === "credit") {
    const amount = formatCredit(settlement.creditCents, settlement.currency);
    return {
      ...base,
      kind: "award_credit",
      tone: "celebrate",
      title: `推薦獎賞 ${amount} 已入賬`,
      body:
        `你朋友完成咗第一個 Deep Task。${amount} 已經作為 credit 入咗你嘅 Stripe 戶口，` +
        `下次續費自動扣減。${milestoneSuffix}`,
      ctaLabel: "再推薦多個朋友",
      ctaAction: "refer",
    };
  }

  // Free path: days. If the payout layer paid them already it reports no total,
  // which must not be displayed as "0 日".
  const days = Number.isFinite(settlement.days) ? settlement.days : REFERRAL_BONUS_DAYS;
  return {
    ...base,
    kind: "award_days",
    tone: "celebrate",
    title: milestone ? `推薦成功 +${days} 日 · 達成 ${milestone.count} 個` : `推薦成功 +${days} 日`,
    body: `你朋友完成咗第一個 Deep Task，你同佢都多咗 ${days} 日全功能。${milestoneSuffix}`,
    ctaLabel: "再推薦多個朋友",
    ctaAction: "refer",
  };
}

/**
 * Pure copy builder for the FRIEND side of a two-sided referral award (W144).
 *
 * Bible §6 pays BOTH sides +14 days:
 *
 *     "B completes FIRST Deep Task -> award fires -> both +14 days"
 *
 * but until now only the referrer was ever told. The friend finished their
 * first Deep Task, silently gained the days, and had no idea why. That is the
 * one moment a brand-new user is most likely to become a referrer themselves,
 * and it passed in total silence (§9.1). The meter simply grew.
 *
 * DISPLAY ONLY: `days` is the number the manager actually paid. This function
 * decides nothing and invents nothing.
 *
 * @returns {object} card, or `{skip:true}` when nothing was awarded
 */
function buildWelcomeCopy(input = {}) {
  const claim = input.claim || {};
  const referrerCode = claim.referrerCode || null;
  const base = { placement: "welcome", referrerCode, ctaAction: "refer" };

  // Nothing was paid -> nothing to announce. `not_referred`, `already_claimed`
  // and `invalid_friend_code` are not failures the friend needs a card for, and
  // the referrer's own card is built by buildAwardCopy().
  if (claim.awarded !== true) {
    return { ...base, skip: true, reason: claim.reason || "not_awarded" };
  }

  const days = Number.isFinite(claim.days) ? claim.days : REFERRAL_BONUS_DAYS;
  return {
    ...base,
    kind: "welcome_bonus",
    tone: "celebrate",
    title: `推薦獎賞 +${days} 日已開通`,
    body:
      `你朋友介紹你嚟 YOY，你完成咗第一個 Deep Task — ${days} 日全功能已經加咗入你嘅帳戶。` +
      `介紹你嘅朋友同時都得到 ${days} 日。`,
    ctaLabel: "介紹朋友一齊用",
    ctaAction: "refer",
  };
}

// ----------------------------------------------------------------------- class

class ReferralNotifier {
  /**
   * @param {object} [opts]
   * @param {string} [opts.dir]            state directory (tests)
   * @param {string} [opts.storePath]      explicit outbox path (tests)
   * @param {() => number} [opts.clock]
   * @param {() => Buffer} [opts.randomFn] deterministic ids (tests)
   * @param {object} [opts.transports]     { email(n,ctx), telegram(n,ctx) }
   * @param {object} [opts.env]            env-var source (defaults to process.env)
   */
  constructor(opts = {}) {
    this.storePath = opts.storePath || path.join(resolveAppDataDir(opts.dir, "ReferralNotifier"), FILE_NAME);
    this._clock = typeof opts.clock === "function" ? opts.clock : Date.now;
    this._randomFn = typeof opts.randomFn === "function" ? opts.randomFn : null;
    this.transports = opts.transports && typeof opts.transports === "object" ? opts.transports : {};
    this.env = opts.env && typeof opts.env === "object" ? opts.env : process.env;
    this._state = null;
  }

  // ---------------------------------------------------------------- state io

  _load() {
    if (this._state) return this._state;
    let parsed = null;
    try {
      parsed = JSON.parse(fs.readFileSync(this.storePath, "utf8"));
    } catch (e) {
      logger.debug?.(`[ReferralNotifier] Outbox unreadable, starting clean: ${e.message}`);
      parsed = null;
    }
    if (!parsed || parsed.version !== STATE_VERSION) {
      this._state = _emptyState(this._clock());
      return this._state;
    }
    this._state = {
      ..._emptyState(this._clock()),
      ...parsed,
      notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
    };
    return this._state;
  }

  _save() {
    const state = this._load();
    state.lastUpdatedAt = new Date(this._clock()).toISOString();
    // Trim oldest-first; the newest card is the one the user will act on.
    if (state.notifications.length > MAX_OUTBOX) {
      state.notifications = state.notifications.slice(-MAX_OUTBOX);
    }
    try {
      // batch156: was a fixed `${storePath}.tmp` scratch + one un-retried renameSync
      // whose collisions silently dropped award notifications (the batch74..155
      // disease) — now the shared atomic util: unique scratch + 10x bounded land,
      // chmod 0o600 best-effort after the atomic land (batch154 style).
      writeJsonAtomicSync(this.storePath, state, 2);
      try {
        fs.chmodSync(this.storePath, 0o600);
      } catch (chmodErr) {
        logger.debug?.(`[ReferralNotifier] chmod 0o600 best-effort skipped: ${chmodErr.message}`);
      }
    } catch (e) {
      // An outbox that cannot be written must never crash the app or the award.
      logger.warn?.(`[ReferralNotifier] save failed: ${e.message}`);
    }
    return state;
  }

  /**
   * Unique per card, even when the injected random source is degenerate.
   * A duplicated id would make markSeen() clear the wrong banner (and two awards
   * from one friend would collapse into one), so uniqueness is enforced here
   * rather than trusted to the entropy source.
   */
  _newId() {
    const bytes = (this._randomFn || crypto.randomBytes)(8);
    this._idSeq = (this._idSeq || 0) + 1;
    return `${Buffer.from(bytes).toString("hex")}-${this._idSeq}`;
  }

  // ------------------------------------------------------------- channel plan

  /**
   * Which channels can actually send right now.
   * A missing credential is a pending item, not an error — the in-app card already
   * carries the message, so nothing is lost while email/Telegram wait.
   *
   * @returns {{ready:string[], pending:string[]}}
   */
  channelPlan() {
    const env = this.env || {};
    const ready = [CHANNEL_IN_APP];
    const pending = [];

    // Single readiness owner: referral-transports.js (adapter must also exist).
    const emailReady = typeof this.transports.email === "function" && canSendEmail(env);
    if (emailReady) ready.push(CHANNEL_EMAIL);
    else pending.push(CHANNEL_EMAIL);

    const tgReady = typeof this.transports.telegram === "function" && canSendTelegram(env);
    if (tgReady) ready.push(CHANNEL_TELEGRAM);
    else pending.push(CHANNEL_TELEGRAM);

    return { ready, pending };
  }

  /** Actionable TODOs — delegated to the single owner credentialTodo() in referral-transports.js. */
  pendingCredentialTodos() {
    const { pending } = this.channelPlan();
    const todos = [];
    if (pending.includes(CHANNEL_EMAIL)) todos.push(credentialTodo(CHANNEL_EMAIL));
    if (pending.includes(CHANNEL_TELEGRAM)) todos.push(credentialTodo(CHANNEL_TELEGRAM));
    return todos;
  }

  // ---------------------------------------------------------------- dispatch

  /**
   * Persist first, deliver second. The on-disk card IS the in-app channel, so
   * an award can never be lost to a network failure.
   */
  async _fanout(notification, ctx = {}) {
    const { ready, pending } = this.channelPlan();
    const channels = { [CHANNEL_IN_APP]: "ok" };

    for (const channel of ready) {
      if (channel === CHANNEL_IN_APP) continue;
      try {
        await this.transports[channel](notification, ctx);
        channels[channel] = "ok";
      } catch (e) {
        // Best-effort by design: the message is already on disk for the user.
        logger.warn?.(`[ReferralNotifier] ${channel} delivery failed: ${e.message}`);
        channels[channel] = "failed";
      }
    }
    for (const channel of pending) channels[channel] = "pending_transport";

    notification.channels = channels;
    this._save();
    return channels;
  }

  /**
   * Tell the referrer that a friend's award landed.
   *
   * @param {object} completion  result of recordFriendCompletion()
   * @param {object} settlement  result of referralPayout.settle()
   * @param {object} [ctx]       transport context (plan, email, chatId…)
   * @returns {Promise<object>}  { notified, id?, reason?, channels? }
   */
  async notifyAward(completion = {}, settlement = {}, ctx = {}) {
    const copy = buildAwardCopy({ completion, settlement, now: this._clock() });
    if (copy.skip) return { notified: false, reason: copy.reason || "skipped" };

    const dedupeKey = [
      copy.friendCode || "unknown",
      completion.totalAwards || 0,
      settlement.kind || copy.kind || "none",
    ].join(":");

    const state = this._load();
    if (state.notifications.some((n) => n.dedupeKey === dedupeKey)) {
      return { notified: false, reason: "duplicate" };
    }

    const notification = {
      id: this._newId(),
      dedupeKey,
      kind: copy.kind,
      tone: copy.tone,
      title: copy.title,
      body: copy.body,
      ctaLabel: copy.ctaLabel,
      ctaAction: _validAction(copy.ctaAction),
      placement: copy.placement || "award",
      friendCode: copy.friendCode || null,
      createdAt: new Date(this._clock()).toISOString(),
      seen: false,
      channels: {},
      meta: {
        days: Number.isFinite(settlement.days) ? settlement.days : 0,
        creditCents: Number.isFinite(settlement.creditCents) ? settlement.creditCents : 0,
        currency: settlement.currency || "",
        totalAwards: completion.totalAwards || 0,
        milestone: completion.milestone ? completion.milestone.count : null,
        plan: ctx.plan || null,
      },
    };

    // Write the in-app card BEFORE touching the network.
    state.notifications.push(notification);
    this._save();

    const channels = await this._fanout(notification, ctx);
    return { notified: true, id: notification.id, kind: notification.kind, channels, notification };
  }

  /**
   * Tell the FRIEND that their own welcome bonus landed (W144, Bible §6).
   *
   * Same contract as notifyAward(): the in-app card is persisted BEFORE the
   * first await, so a caller may fire this and forget it. A dead SMTP key, an
   * offline machine or a closed app can never swallow a reward the user
   * already owns — the card is already on disk for the inbox to render.
   *
   * @param {object} claim  result of referralManager.claimWelcomeBonus()
   * @param {object} [ctx]  transport context (plan, email, chatId...)
   * @returns {Promise<object>} { notified, id?, reason?, channels? }
   */
  async notifyWelcomeBonus(claim = {}, ctx = {}) {
    const copy = buildWelcomeCopy({ claim, now: this._clock() });
    if (copy.skip) return { notified: false, reason: copy.reason || "skipped" };

    // One welcome card per referrer. claimWelcomeBonus() is already once-only,
    // but a replayed boot must never stack a second identical banner.
    const dedupeKey = ["welcome", copy.referrerCode || "unknown"].join(":");
    const state = this._load();
    if (state.notifications.some((n) => n.dedupeKey === dedupeKey)) {
      return { notified: false, reason: "duplicate" };
    }

    const notification = {
      id: this._newId(),
      dedupeKey,
      kind: copy.kind,
      tone: copy.tone,
      title: copy.title,
      body: copy.body,
      ctaLabel: copy.ctaLabel,
      ctaAction: _validAction(copy.ctaAction),
      placement: copy.placement,
      friendCode: null,
      referrerCode: copy.referrerCode,
      createdAt: new Date(this._clock()).toISOString(),
      seen: false,
      channels: {},
      meta: {
        days: Number.isFinite(claim.days) ? claim.days : 0,
        creditCents: 0,
        currency: "",
        totalAwards: 0,
        milestone: null,
        plan: ctx.plan || null,
        side: "friend",
      },
    };

    // Write the in-app card BEFORE touching the network (local-first).
    state.notifications.push(notification);
    this._save();

    const channels = await this._fanout(notification, ctx);
    return { notified: true, id: notification.id, kind: notification.kind, channels, notification };
  }

  // ------------------------------------------------------------- read model

  /** Newest first — that is the order the UI renders. */
  list(opts = {}) {
    const state = this._load();
    const rows = opts.unseenOnly === true ? state.notifications.filter((n) => n.seen !== true) : state.notifications;
    return rows.slice().reverse();
  }

  unseenCount() {
    return this._load().notifications.filter((n) => n.seen !== true).length;
  }

  /** Mark cards as seen. Accepts an id or an array of ids. */
  markSeen(ids) {
    const set = new Set(Array.isArray(ids) ? ids : [ids]);
    const state = this._load();
    let changed = 0;
    for (const n of state.notifications) {
      if (set.has(n.id) && n.seen !== true) {
        n.seen = true;
        n.seenAt = new Date(this._clock()).toISOString();
        changed += 1;
      }
    }
    if (changed > 0) this._save();
    return changed;
  }

  markAllSeen() {
    const state = this._load();
    const at = new Date(this._clock()).toISOString();
    let changed = 0;
    for (const n of state.notifications) {
      if (n.seen !== true) {
        n.seen = true;
        n.seenAt = at;
        changed += 1;
      }
    }
    if (changed > 0) this._save();
    return changed;
  }

  getStats() {
    const rows = this._load().notifications;
    return {
      total: rows.length,
      unseen: rows.filter((n) => n.seen !== true).length,
      awards: rows.filter((n) => n.tone === "celebrate").length,
      channels: this.channelPlan(),
    };
  }
}

module.exports = {
  ReferralNotifier,
  buildAwardCopy,
  buildWelcomeCopy,
  formatCredit,
  CTA_ACTIONS,

  CHANNEL_EMAIL,
  CHANNEL_TELEGRAM,
  EMAIL_ENV,
  TELEGRAM_ENV,
  MAX_OUTBOX,
};
