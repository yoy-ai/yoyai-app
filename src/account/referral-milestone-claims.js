/**
 * YOY Developer: Referral Milestone CLAIM RECEIPTS   [W125]
 * =====================================================================
 * THE DEFECT THIS FIXES
 * ---------------------
 * Bible §6 promises a ladder: "3 referrals = +1 month Pro · 10 = +6 months ·
 * 20 = lifetime Pro". `ReferralManager.recordFriendCompletion()` computes the
 * rung and then does this, in this order:
 *
 *     state.claimedMilestones.push(milestone.count);
 *     this._save();                      // <- the rung is now "claimed", for good
 *     this._payBonus(totalDays);         // <- ...but only DAYS are paid here
 *
 * Everything with real money value is decided LATER, in another module, in
 * another currency: `ReferralPayout.settle()` turns "1 month Pro" into a Stripe
 * credit, and rung 20 into a lifetime grant. That call is asynchronous and can
 * come back as `needsReconcile`, `fallback`, `credit_fallback:*`, or
 * `lifetime_no_grant_sink` — i.e. NOT delivered.
 *
 * Nothing recorded which of those actually happened. So the array the W122
 * ladder renders as "已發放" (paid) can be a straight lie: the rung is burned in
 * `claimedMilestones`, `_milestoneFor()` will never offer it again, and the user
 * is never told. Bible §5/§9.1 forbid exactly that — the product may refuse, it
 * may never go quiet, and it must never quietly keep the reward.
 *
 * This module is the missing receipt layer. It answers one question per rung:
 * *was the thing we promised actually delivered?* — and refuses to answer
 * "yes" unless the payout layer proved it.
 *
 * HARD RULES honoured here
 *   1. NO POLICY. No rung, day-count, month-count or price is invented. A
 *      receipt only ever repeats what `referral-manager` promised and what
 *      `referral-payout` reported. Display/data only.
 *   2. NEVER SILENT. `describe()` has no branch that returns an empty string —
 *      pending, delivered, undelivered and orphan all speak.
 *   3. NEVER OPTIMISTIC. `needsReconcile`, `fallback` and
 *      `lifetime_no_grant_sink` are recorded as UNDELIVERED, not delivered.
 *   4. IDEMPOTENT. One receipt per rung, keyed by milestone count. Re-settling
 *      never resets a delivered receipt back to pending.
 *   5. FAIL SOFT. Every public method returns a value; nothing throws into the
 *      award path (Bible §9.6 — referral must not break billing).
 *
 * Wiring:
 *   ReferralManager (promise) -> EntitlementGate.settleReferralAward()
 *     -> ReferralPayout.settle()  (truth about delivery)
 *     -> this ledger (receipt)    -> IPC -> renderer celebration panel
 */

const fs = require("fs");
const path = require("path");
const logger = require("../runtime/logger.js");
const { resolveAppDataDir } = require("./machine-identity.js");
// batch149: shared atomic-write util (unique scratch + bounded EPERM/EACCES/EBUSY rename retry)
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write.js");

const STATE_VERSION = 1;
const FILE_NAME = "referral-milestone-claims.json";

/** Bounded — a receipt log must never grow without limit. */
const MAX_CLAIMS = 40;

const STATUS_PENDING = "pending";
const STATUS_DELIVERED = "delivered";
const STATUS_UNDELIVERED = "undelivered";

/** Payout kinds that prove value actually reached the user. */
const DELIVERING_KINDS = Object.freeze(["days", "credit", "lifetime_pro"]);

const CURRENCY_SYMBOLS = Object.freeze({
  AUD: "$",
  USD: "$",
  NZD: "$",
  CAD: "$",
  SGD: "$",
  GBP: "\u00a3",
  EUR: "\u20ac",
});

/** Canonical copy. Contains NO policy digits — every number is from a receipt. */
function copy() {
  return {
    title: "里程碑發放紀錄",
    unavailable: "里程碑發放紀錄暫時讀唔到 — 但推薦照樣計數，你嘅獎賞紀錄冇受影響。",
    none: "仲未有里程碑發放紀錄。朋友完成佢第一個 Deep Task 就會計一個推薦。",
    pending: "里程碑獎賞處理中，通常幾秒內完成 — 你嘅獎賞唔會消失。",
    undelivered: "呢一級里程碑未確認發放到手，已經排隊自動補發 — 你嘅獎賞唔會消失。",
    orphan: "你已經達成呢一級，但未見發放紀錄，已經排隊補發。",
    deliveredLifetime: "已發放：終身 Pro。",
    deliveredGeneric: "已發放。",
  };
}

// --------------------------------------------------------------------- helpers

function _int(value, min = -Infinity) {
  const n = typeof value === "string" ? (value.trim() === "" ? NaN : Number(value)) : value;
  return typeof n === "number" && Number.isFinite(n) && Math.floor(n) > min ? Math.floor(n) : null;
}
const toCount = (value) => _int(value, 0),
  toInt = (value) => _int(value);

function str(value) {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function _emptyState(now) {
  return {
    version: STATE_VERSION,
    claims: [],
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

/**
 * Turn a payout settlement into a delivery verdict. This is the single most
 * important rule in the file: only an explicit, successful payout counts.
 *
 * @param {object} settlement referral-payout result
 * @returns {{delivered:boolean, kind:string|null, reason:string|null}}
 */
function classifySettlement(settlement) {
  if (!settlement || typeof settlement !== "object") {
    return { delivered: false, kind: null, reason: "no_settlement" };
  }
  const reason = settlement.reason ? str(settlement.reason) : null;

  // Dedupe: a repeat settle means a previous call already handled this award.
  // Never downgrade a receipt that already says delivered.
  if (reason === "already_settled") {
    return { delivered: null, kind: settlement.kind || null, reason };
  }
  if (settlement.settled !== true) {
    return { delivered: false, kind: settlement.kind || null, reason: reason || "not_settled" };
  }
  // Explicitly flagged for later reconciliation == not handed over yet.
  if (settlement.needsReconcile === true || settlement.fallback === true) {
    return { delivered: false, kind: settlement.kind || null, reason: reason || "needs_reconcile" };
  }
  const kind = str(settlement.kind);
  if (kind === "lifetime_pro" && settlement.lifetimePro !== true) {
    // _lifetime() with no grant sink: recorded for reconciliation, NOT granted.
    return { delivered: false, kind, reason: reason || "lifetime_no_grant_sink" };
  }
  if (!DELIVERING_KINDS.includes(kind)) {
    return { delivered: false, kind: kind || null, reason: reason || "unknown_kind" };
  }
  return { delivered: true, kind, reason };
}

// ------------------------------------------------------------------------- API

class MilestoneClaimLedger {
  constructor(opts = {}) {
    this.dir = resolveAppDataDir(opts.dir, "MilestoneClaims");
    this.file = opts.file || path.join(this.dir, FILE_NAME);
    this._clock = typeof opts.clock === "function" ? opts.clock : () => Date.now();
    this._cache = null;
  }

  _now(at) {
    if (Number.isFinite(at)) return at;
    try {
      return this._clock();
    } catch (e) {
      return Date.now();
    }
  }

  _load() {
    if (this._cache) return this._cache;
    let state = null;
    try {
      const raw = fs.readFileSync(this.file, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && Array.isArray(parsed.claims)) {
        state = {
          version: STATE_VERSION,
          claims: parsed.claims
            .filter((c) => c && toCount(c.count) !== null)
            .map((c) => ({
              count: toCount(c.count),
              label: str(c.label),
              days: toInt(c.days),
              months: toInt(c.months),
              lifetime: c.lifetime === true,
              friendCode: c.friendCode ? str(c.friendCode) : null,
              totalAwards: toInt(c.totalAwards),
              status: [STATUS_PENDING, STATUS_DELIVERED, STATUS_UNDELIVERED].includes(c.status)
                ? c.status
                : STATUS_PENDING,
              claimedAt: str(c.claimedAt) || null,
              settledAt: str(c.settledAt) || null,
              kind: c.kind ? str(c.kind) : null,
              creditCents: toInt(c.creditCents),
              currency: c.currency ? str(c.currency) : null,
              reason: c.reason ? str(c.reason) : null,
              attempts: toInt(c.attempts) || 0,
              orphan: c.orphan === true,
            })),
          lastUpdatedAt: str(parsed.lastUpdatedAt) || new Date(this._now()).toISOString(),
        };
      }
    } catch (e) {
      if (e && e.code !== "ENOENT") {
        logger.warn?.(`[MilestoneClaims] unreadable ledger: ${e.message}`);
      }
    }
    this._cache = state || _emptyState(this._now());
    return this._cache;
  }

  _save(state) {
    this._cache = state;
    try {
      state.lastUpdatedAt = new Date(this._now()).toISOString();
      // batch149: shared writeJsonAtomicSync (batch83 util) = unique scratch
      // name + rename with bounded EPERM/EACCES/EBUSY backoff. The previous
      // fixed `${this.file}.tmp` + un-retried renameSync lost the receipt on
      // the first Windows rename hiccup (AV/indexer) and collided across
      // concurrent writers - a lost PENDING claim means ReferralManager can
      // re-burn the rung, a lost DELIVERED receipt means the payout layer
      // double-settles. Parent-dir mkdir lives in the util. Byte format
      // unchanged (JSON.stringify(state, null, 2), util default spacing 2).
      writeJsonAtomicSync(this.file, state);
      // POSIX: preserve the legacy 0o600 (claim receipts carry creditCents);
      // the shared util creates with default perms. Windows ignores mode.
      // [W117-family] a receipt whose perms could not be tightened is a real
      // (security) degrade, not a nothing — say so instead of dropping it.
      try {
        fs.chmodSync(this.file, 0o600);
      } catch (e) {
        logger.warn?.(`[MilestoneClaims] chmod 0600 on receipt ledger failed (perms stay default): ${e.message}`);
      }
    } catch (e) {
      // scratch residue is owned by the atomic-write util alone (it unlinks
      // its own scratch on throw and warn-once names any strand for reaping)
      // A receipt that cannot be persisted must not break the award path.
      logger.warn?.(`[MilestoneClaims] cannot persist ledger: ${e.message}`);
    }
    return state;
  }

  /**
   * Record the PROMISE for a rung. Called when the award fires, before the
   * payout layer has spoken. Idempotent per count.
   */
  recordClaim(input = {}) {
    try {
      const count = toCount(input.count);
      if (count === null) return { ok: false, reason: "invalid_count", claim: null };
      const now = this._now(input.at);
      const state = this._load();
      const existing = state.claims.find((c) => c.count === count);
      if (existing) return { ok: true, created: false, claim: { ...existing } };

      const claim = {
        count,
        label: str(input.label),
        days: toInt(input.days),
        months: toInt(input.months),
        lifetime: input.lifetime === true,
        friendCode: input.friendCode ? str(input.friendCode) : null,
        totalAwards: toInt(input.totalAwards),
        status: STATUS_PENDING,
        claimedAt: new Date(now).toISOString(),
        settledAt: null,
        kind: null,
        creditCents: null,
        currency: null,
        reason: null,
        attempts: 0,
        orphan: false,
      };
      state.claims.push(claim);
      if (state.claims.length > MAX_CLAIMS) {
        // Newest kept; a delivered receipt is never dropped before an older one.
        state.claims = state.claims.slice(-MAX_CLAIMS);
      }
      this._save(state);
      return { ok: true, created: true, claim: { ...claim } };
    } catch (e) {
      logger.warn?.(`[MilestoneClaims] recordClaim failed: ${e.message}`);
      return { ok: false, reason: e.message, claim: null };
    }
  }

  /**
   * Record what the payout layer actually did for a rung.
   * Accepts either a raw settlement (`settlement`) or an explicit verdict.
   */
  recordDelivery(input = {}) {
    try {
      const count = toCount(input.count);
      if (count === null) return { ok: false, reason: "invalid_count", claim: null };
      const now = this._now(input.at);
      const state = this._load();
      const claim = state.claims.find((c) => c.count === count);
      if (!claim) return { ok: false, reason: "no_claim", claim: null };

      const verdict = input.settlement
        ? classifySettlement(input.settlement)
        : {
            delivered: input.delivered === true ? true : input.delivered === false ? false : null,
            kind: input.kind ? str(input.kind) : null,
            reason: input.reason ? str(input.reason) : null,
          };

      // `null` verdict (dedupe / already settled) must never overwrite history.
      if (verdict.delivered === null) {
        return { ok: true, changed: false, claim: { ...claim } };
      }
      // A delivered receipt is terminal — a later flaky retry cannot un-pay it.
      if (claim.status === STATUS_DELIVERED && verdict.delivered === false) {
        return { ok: true, changed: false, claim: { ...claim } };
      }

      claim.status = verdict.delivered ? STATUS_DELIVERED : STATUS_UNDELIVERED;
      claim.settledAt = new Date(now).toISOString();
      claim.attempts = (claim.attempts || 0) + 1;
      if (verdict.kind) claim.kind = verdict.kind;
      if (verdict.reason) claim.reason = verdict.reason;
      // Money can arrive either nested in a raw payout settlement or directly
      // as an explicit verdict. Both must be persisted — a receipt that forgets
      // the amount cannot prove what was handed over (found by w125 test).
      const money = input.settlement && typeof input.settlement === "object" ? input.settlement : input;
      if (Number.isFinite(money.creditCents)) {
        claim.creditCents = Math.round(money.creditCents);
      }
      if (money.currency) claim.currency = str(money.currency);
      claim.orphan = false;
      this._save(state);
      return { ok: true, changed: true, claim: { ...claim } };
    } catch (e) {
      logger.warn?.(`[MilestoneClaims] recordDelivery failed: ${e.message}`);
      return { ok: false, reason: e.message, claim: null };
    }
  }

  /** Convenience: settle a rung straight from a referral-payout result. */
  settleFromSettlement(count, settlement, opts = {}) {
    return this.recordDelivery({ count, settlement, at: opts.at });
  }

  /**
   * Close the historical hole: `claimedMilestones` may already contain rungs
   * that were burned before this ledger existed (or before the payout failed).
   * Any claimed count with no receipt becomes an explicit ORPHAN — spoken, not
   * swallowed, and never silently marked paid.
   *
   * @param {number[]} claimedCounts ReferralManager's claimedMilestones
   */
  reconcile(claimedCounts, opts = {}) {
    try {
      const counts = Array.isArray(claimedCounts) ? claimedCounts.map(toCount).filter(Boolean) : [];
      if (!counts.length) return { ok: true, created: 0, orphans: [] };
      const now = this._now(opts.at);
      const state = this._load();
      const orphans = [];
      for (const count of counts) {
        const existing = state.claims.find((c) => c.count === count);
        if (existing) {
          if (existing.status === STATUS_UNDELIVERED) orphans.push({ ...existing });
          continue;
        }
        const claim = {
          count,
          label: "",
          days: null,
          months: null,
          lifetime: false,
          friendCode: null,
          totalAwards: null,
          status: STATUS_UNDELIVERED,
          claimedAt: null,
          settledAt: new Date(now).toISOString(),
          kind: null,
          creditCents: null,
          currency: null,
          reason: "claimed_without_receipt",
          attempts: 0,
          orphan: true,
        };
        state.claims.push(claim);
        orphans.push({ ...claim });
      }
      if (orphans.length) {
        state.claims.sort((a, b) => a.count - b.count);
        this._save(state);
      }
      return { ok: true, created: orphans.length, orphans };
    } catch (e) {
      logger.warn?.(`[MilestoneClaims] reconcile failed: ${e.message}`);
      return { ok: false, reason: e.message, created: 0, orphans: [] };
    }
  }

  /**
   * Human sentence for one receipt. NEVER returns "".
   * @returns {{status:string, tone:string, text:string, count:number}}
   */
  describe(claim = {}) {
    const c = copy();
    const count = toCount(claim.count) || 0;
    const status = claim.status || STATUS_PENDING;
    if (status === STATUS_DELIVERED) {
      if (claim.kind === "lifetime_pro" || claim.lifetime === true) {
        return { status, tone: "success", text: c.deliveredLifetime, count };
      }
      if (claim.kind === "credit" && Number.isFinite(claim.creditCents) && claim.creditCents > 0) {
        return {
          status,
          tone: "success",
          text: `已發放：${formatCredit(claim.creditCents, claim.currency)} Pro 回贈，已經綁咗落你戶口。`,
          count,
        };
      }
      if (claim.kind === "days" && Number.isFinite(claim.days) && claim.days > 0) {
        return { status, tone: "success", text: `已發放：+${claim.days} 日全功能。`, count };
      }
      return { status, tone: "success", text: c.deliveredGeneric, count };
    }
    if (status === STATUS_UNDELIVERED) {
      return {
        status,
        tone: "warning",
        text: claim.orphan === true ? c.orphan : c.undelivered,
        count,
      };
    }
    return { status: STATUS_PENDING, tone: "neutral", text: c.pending, count };
  }

  _summary(state) {
    const claims = state && Array.isArray(state.claims) ? state.claims : [];
    return {
      total: claims.length,
      delivered: claims.filter((c) => c.status === STATUS_DELIVERED).length,
      pending: claims.filter((c) => c.status === STATUS_PENDING).length,
      undelivered: claims.filter((c) => c.status === STATUS_UNDELIVERED).length,
    };
  }

  /** Raw persisted state (copy). */
  getState() {
    const state = this._load();
    return {
      version: state.version,
      claims: state.claims.map((c) => ({ ...c })),
      lastUpdatedAt: state.lastUpdatedAt,
      summary: this._summary(state),
    };
  }

  /**
   * Payload for the renderer celebration panel. Always speaks.
   * @returns {{success:boolean, claims:object[], summary:object, spoken:string[]}}
   */
  getPanel(opts = {}) {
    const c = copy();
    try {
      const state = this._load();
      const limit = Number.isFinite(opts.limit) && opts.limit > 0 ? Math.floor(opts.limit) : MAX_CLAIMS;
      // Newest rungs first: the celebration the user cares about is the latest.
      const claims = state.claims
        .slice()
        .sort((a, b) => b.count - a.count)
        .slice(0, limit)
        .map((claim) => {
          const d = this.describe(claim);
          return {
            count: claim.count,
            label: claim.label,
            status: d.status,
            tone: d.tone,
            text: d.text,
            kind: claim.kind,
            months: claim.months,
            lifetime: claim.lifetime === true,
            creditCents: claim.creditCents,
            currency: claim.currency,
            reason: claim.reason,
            orphan: claim.orphan === true,
            claimedAt: claim.claimedAt,
            settledAt: claim.settledAt,
          };
        });
      const summary = this._summary(state);
      const spoken = [];
      if (!claims.length) spoken.push(c.none);
      if (summary.pending > 0) spoken.push(c.pending);
      if (summary.undelivered > 0) spoken.push(c.undelivered);
      return { success: true, claims, summary, spoken };
    } catch (e) {
      logger.warn?.(`[MilestoneClaims] getPanel failed: ${e.message}`);
      return {
        success: false,
        claims: [],
        summary: { total: 0, delivered: 0, pending: 0, undelivered: 0 },
        spoken: [c.unavailable],
      };
    }
  }

  /** Count of rungs that say delivered — for the badge. */
  deliveredCount() {
    try {
      return this._summary(this._load()).delivered;
    } catch (e) {
      return 0;
    }
  }
}

// -------------------------------------------------------------------- shared

let _shared = null;

function getSharedLedger(opts = {}) {
  if (!_shared) _shared = new MilestoneClaimLedger(opts);
  return _shared;
}

module.exports = {
  MilestoneClaimLedger,
  getSharedLedger,

  classifySettlement,
  formatCredit,
  copy,
  toCount,
  MAX_CLAIMS,
  STATUS_PENDING,
  STATUS_DELIVERED,
  STATUS_UNDELIVERED,
  FILE_NAME,
};
