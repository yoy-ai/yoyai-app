/**
 * YOY — Referral milestone RE-GRANT queue (W143)
 * Re-tries W125 receipts whose reason PROVES nothing was handed over
 * (PROVABLY_EMPTY_REASONS); everything else escalates to a human, because a
 * replay of a partially-landed award pays twice (Launch Bible v1.0 §6/§9.1:
 * the award must never evaporate, never silent, never double-pay).
 * All pricing stays in ReferralPayout.settle(); EntitlementGate supplies the
 * `regrant` sink. History: W125 receipts (truth layer), W143 this queue.
 */

const fs = require("fs");
const path = require("path");

const logger = require("../runtime/logger.js");

const { classifySettlement, STATUS_PENDING, STATUS_DELIVERED, toCount } = require("./referral-milestone-claims.js");
const { resolvePersistDir, resolveEmptyState } = require("./persist-dir.js");

/** Bump when the persisted shape changes in a way old files cannot satisfy. */
const STATE_VERSION = 1;

const FILE_NAME = "referral-milestone-regrant.json";

/** Attempts are capped: an award we cannot pay is escalated, never hammered. */
const MAX_ATTEMPTS = 5;

/** Exponential backoff so a flapping Stripe cannot be DDoSed by our own queue. */
const BASE_DELAY_MS = 5 * 60 * 1000; // 5 min
const MAX_DELAY_MS = 6 * 60 * 60 * 1000; // 6 h

/** Spoken buckets. Every rung ends up in exactly one. */
const BUCKET_RETRYABLE = "retryable";
const BUCKET_NEEDS_HUMAN = "needs_human";
const BUCKET_BLOCKED = "blocked";
const BUCKET_EXHAUSTED = "exhausted";
const BUCKET_TERMINAL = "terminal";

const TODO_CREDS =
  "SETUP(creds): set YOY_STRIPE_SECRET_KEY (or STRIPE_SECRET_KEY) so a Pro referral credit can actually be granted — the rung stays queued and visible until then";

const TODO_NO_SINK =
  "SETUP(wiring): no regrant sink — EntitlementGate must supply ReferralPayout.settle() so undelivered rungs can be re-tried";

/**
 * Reasons that PROVE nothing was handed over, so replaying them cannot pay twice.
 * Deliberately a tiny allow-list: the safe default for an unknown reason is
 * "ask a human", not "try again with money".
 */
const PROVABLY_EMPTY_REASONS = Object.freeze(["lifetime_no_grant_sink"]);

/** Reasons that prove something may ALREADY have landed (never auto-replay). */
const PARTIAL_LANDING_FRAGMENTS = Object.freeze(["fallback", "needs_reconcile", "partially"]);

function copy() {
  return {
    retryable: "呢個里程碑獎賞未落實，但可以安全重試 — 我哋會再幫你申請一次。",
    needsHuman: "呢個里程碑獎賞有部分已經發放過，唔可以自動重試（怕重複發放）。已經交咗人手核對，你唔會蝕。",
    orphan: "呢個里程碑喺舊紀錄裡面已經當咗「已領取」，但搵唔到發放紀錄。已經交咗人手核對，唔會當你收咗。",
    blocked: "獎賞排緊隊：付款渠道未接好，所以暫時發放唔到。你嘅資格會一直保留。",
    exhausted: "自動重試已經試過上限。獎賞仍然欠你，已經轉人手跟進 — 唔會靜靜消失。",
    terminal: "呢個里程碑獎賞已經發放。",
    pending: "呢個里程碑獎賞處理緊。",
    delivered: "重試成功，獎賞已經發放。",
    failed: "今次重試未成功，獎賞仍然欠你，會再試。",
  };
}

// ------------------------------------------------------------------ helpers

function str(value) {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Pure classification of ONE receipt. No clock, no IO, no money.
 * @returns {{bucket:string, retryable:boolean, reason:string, text:string}}
 */
function classifyReceipt(claim, opts = {}) {
  const c = copy();
  const maxAttempts = Number.isFinite(opts.maxAttempts) ? opts.maxAttempts : MAX_ATTEMPTS;

  if (!claim || typeof claim !== "object") {
    return { bucket: BUCKET_NEEDS_HUMAN, retryable: false, reason: "no_receipt", text: c.orphan };
  }

  const status = claim.status || STATUS_PENDING;

  // Delivered is terminal — a flaky retry can never un-pay a paid award.
  if (status === STATUS_DELIVERED) {
    return { bucket: BUCKET_TERMINAL, retryable: false, reason: "delivered", text: c.terminal };
  }

  if (status === STATUS_PENDING) {
    // The original settle has not reported yet. Replaying now could race it.
    return { bucket: BUCKET_NEEDS_HUMAN, retryable: false, reason: "still_pending", text: c.pending };
  }

  const reason = str(claim.reason).toLowerCase();

  // Pre-ledger orphans: we do not know what landed, so we never replay.
  if (claim.orphan === true || reason === "claimed_without_receipt") {
    return { bucket: BUCKET_NEEDS_HUMAN, retryable: false, reason: "orphan", text: c.orphan };
  }

  // Something may already be in the user's hands -> human, never money.
  if (_mightHaveLanded(reason)) {
    return {
      bucket: BUCKET_NEEDS_HUMAN,
      retryable: false,
      reason: reason || "partial_landing",
      text: c.needsHuman,
    };
  }

  // Provably empty -> the only safe class to replay automatically.
  if (PROVABLY_EMPTY_REASONS.includes(reason)) {
    const attempts = Number.isFinite(claim.retryAttempts) ? claim.retryAttempts : 0;
    if (attempts >= maxAttempts) {
      return { bucket: BUCKET_EXHAUSTED, retryable: false, reason: "attempts_exhausted", text: c.exhausted };
    }
    return { bucket: BUCKET_RETRYABLE, retryable: true, reason: reason || "provably_empty", text: c.retryable };
  }

  // Unknown reason: conservative default. Never replay money we cannot explain.
  return {
    bucket: BUCKET_NEEDS_HUMAN,
    retryable: false,
    reason: reason || "unclassified",
    text: c.needsHuman,
  };
}

// Single owner for "payout may already be in the user's hands" (was inline loop + class method).
function _mightHaveLanded(reason) {
  return PARTIAL_LANDING_FRAGMENTS.some((f) => str(reason).toLowerCase().includes(f));
}

// --------------------------------------------------------------------- class

class MilestoneRegrantQueue {
  /**
   * @param {object}   [opts]
   * @param {string}   [opts.dir]        state directory
   * @param {object}   [opts.ledger]     MilestoneClaimLedger-like (source of truth)
   * @param {function} [opts.regrant]    async ({count, claim}) => payout settlement
   * @param {function} [opts.clock]      () => ms
   * @param {number}   [opts.maxAttempts]
   */
  constructor(opts = {}) {
    this.dir = resolvePersistDir(opts.dir, "YOY_MILESTONE_REGRANT_DIR", "MilestoneRegrant");
    this.file = opts.file || path.join(this.dir, FILE_NAME);
    this.ledger = opts.ledger || null;
    this.regrant = typeof opts.regrant === "function" ? opts.regrant : null;
    this._clock = typeof opts.clock === "function" ? opts.clock : () => Date.now();
    this.maxAttempts = Number.isFinite(opts.maxAttempts) ? opts.maxAttempts : MAX_ATTEMPTS;
    this.baseDelayMs = Number.isFinite(opts.baseDelayMs) ? opts.baseDelayMs : BASE_DELAY_MS;
    this.maxDelayMs = Number.isFinite(opts.maxDelayMs) ? opts.maxDelayMs : MAX_DELAY_MS;
    this._cache = null;
  }

  _now(at) {
    if (Number.isFinite(at)) return at;
    try {
      return this._clock();
    } catch (e) {
      // Bounded log: a broken clock silently distorting backoff is undebuggable.
      logger.warn?.(`[MilestoneRegrant] clock threw, falling back to Date.now(): ${e.message}`);
      return Date.now();
    }
  }

  _load() {
    if (this._cache) return this._cache;
    let state = resolveEmptyState(STATE_VERSION);
    try {
      if (fs.existsSync(this.file)) {
        const raw = fs.readFileSync(this.file, "utf8");
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") {
          state = {
            version: parsed.version || STATE_VERSION,
            entries: parsed.entries && typeof parsed.entries === "object" ? parsed.entries : {},
            lastUpdatedAt: parsed.lastUpdatedAt || null,
          };
        }
      }
    } catch (e) {
      // Corrupt file must not lose the rung: start clean, keep going.
      logger.warn?.(`[MilestoneRegrant] state unreadable, starting fresh: ${e.message}`);
      state = resolveEmptyState(STATE_VERSION);
    }
    this._cache = state;
    return state;
  }

  _save(state) {
    try {
      state.lastUpdatedAt = new Date(this._now()).toISOString();
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(state, null, 2), "utf8");
      this._cache = state;
      return true;
    } catch (e) {
      logger.warn?.(`[MilestoneRegrant] save failed: ${e.message}`);
      return false;
    }
  }

  _entry(state, count) {
    const key = String(count);
    const e = state.entries[key];
    if (e && typeof e === "object") {
      return {
        attempts: Number.isFinite(e.attempts) ? e.attempts : 0,
        lastAttemptAt: Number.isFinite(e.lastAttemptAt) ? e.lastAttemptAt : null,
      };
    }
    return { attempts: 0, lastAttemptAt: null };
  }

  /** Exponential backoff. Returns the earliest ms a retry may run. */
  nextAttemptAt(count, opts = {}) {
    const state = this._load();
    const entry = this._entry(state, count);
    if (entry.lastAttemptAt === null) return null;
    const delay = Math.min(this.baseDelayMs * 2 ** (entry.attempts - 1), this.maxDelayMs);
    return entry.lastAttemptAt + Math.max(delay, 0);
  }

  /** Single owner for "a ledger claim as seen through its retry bookkeeping". */
  _viewOf(claim, attempts) {
    return classifyReceipt({ ...claim, retryAttempts: attempts }, { maxAttempts: this.maxAttempts });
  }

  /** Receipts from the ledger, never throwing. */
  _claims() {
    try {
      if (!this.ledger || typeof this.ledger.getState !== "function") return [];
      const state = this.ledger.getState();
      return state && Array.isArray(state.claims) ? state.claims : [];
    } catch (e) {
      logger.warn?.(`[MilestoneRegrant] ledger unreadable: ${e.message}`);
      return [];
    }
  }

  /**
   * What WOULD happen, with no side effects. Always speaks (Bible §9.1).
   * @returns {{buckets:object, retryable:Array, todos:string[], counts:object}}
   */
  plan(opts = {}) {
    const now = this._now(opts.now);
    const state = this._load();
    const out = {
      buckets: {
        [BUCKET_RETRYABLE]: [],
        [BUCKET_NEEDS_HUMAN]: [],
        [BUCKET_BLOCKED]: [],
        [BUCKET_EXHAUSTED]: [],
        [BUCKET_TERMINAL]: [],
      },
      retryable: [],
      due: [],
      todos: [],
      counts: {},
      now,
    };

    const claims = this._claims();
    for (const claim of claims) {
      const count = toCount(claim.count);
      if (count === null) continue;
      const entry = this._entry(state, count);
      const verdict = this._viewOf(claim, entry.attempts);

      const { bucket, text } = this._speakVerdict(verdict);
      const row = {
        count,
        bucket,
        text,
        reason: verdict.reason,
        attempts: entry.attempts,
        nextAttemptAt: this.nextAttemptAt(count, { now }),
      };
      out.buckets[bucket].push(row);
      if (bucket === BUCKET_RETRYABLE) {
        out.retryable.push(row);
        if (row.nextAttemptAt === null || row.nextAttemptAt <= now) out.due.push(row);
      }
    }

    if (out.buckets[BUCKET_BLOCKED].length) out.todos.push(TODO_NO_SINK);
    if (out.buckets[BUCKET_NEEDS_HUMAN].length) out.todos.push(TODO_CREDS);
    if (out.buckets[BUCKET_EXHAUSTED].length) out.todos.push(TODO_CREDS);

    out.counts = {
      total: claims.length,
      retryable: out.buckets[BUCKET_RETRYABLE].length,
      due: out.due.length,
      needsHuman: out.buckets[BUCKET_NEEDS_HUMAN].length,
      blocked: out.buckets[BUCKET_BLOCKED].length,
      exhausted: out.buckets[BUCKET_EXHAUSTED].length,
      terminal: out.buckets[BUCKET_TERMINAL].length,
    };
    return out;
  }

  /** One owner for "the attempt failed": record the ledger, speak the outcome. */
  _failAttempt(count, reason, out, now) {
    this._record(count, { delivered: false, reason }, now);
    out.action = "failed";
    out.reason = reason;
    out.text = copy().failed;
  }

  /**
   * Re-try ONE rung. Only ever pays when classifyReceipt proves it is safe.
   * @returns {Promise<object>} always resolves
   */
  async attempt(count, opts = {}) {
    const out = {
      ok: false,
      count: toCount(count),
      action: "skip",
      reason: null,
      text: "",
      settlement: null,
    };
    if (out.count === null) {
      out.reason = "invalid_count";
      out.text = copy().orphan;
      return out;
    }

    const now = this._now(opts.now);
    const claims = this._claims();
    const claim = claims.find((c) => toCount(c.count) === out.count);
    if (!claim) {
      out.reason = "no_claim";
      out.text = copy().orphan;
      return out;
    }

    const state = this._load();
    const entry = this._entry(state, out.count);
    const verdict = this._viewOf(claim, entry.attempts);

    // Terminal is terminal.
    if (verdict.bucket === BUCKET_TERMINAL) {
      out.ok = true;
      out.action = "skip";
      out.reason = "already_delivered";
      out.text = copy().terminal;
      return out;
    }

    // Partially landed / orphan / unknown -> escalate, never replay money.
    if (verdict.bucket === BUCKET_NEEDS_HUMAN) {
      out.action = "escalate";
      out.reason = verdict.reason;
      out.text = verdict.text;
      return out;
    }

    if (verdict.bucket === BUCKET_EXHAUSTED) {
      out.action = "exhausted";
      out.reason = "attempts_exhausted";
      out.text = copy().exhausted;
      return out;
    }

    // No sink at all: nothing was tried, so attempts must NOT be burned.
    if (!this.regrant) {
      out.action = "blocked";
      out.reason = "no_regrant_sink";
      out.text = copy().blocked;
      out.todo = TODO_NO_SINK;
      return out;
    }

    // Backoff gate.
    if (opts.force !== true && entry.lastAttemptAt !== null) {
      const next = this.nextAttemptAt(out.count, { now });
      if (next !== null && next > now) {
        out.action = "deferred";
        out.reason = "backoff";
        out.nextAttemptAt = next;
        out.text = copy().retryable;
        return out;
      }
    }

    // Count the attempt BEFORE calling out, so a throw cannot loop forever.
    state.entries[String(out.count)] = {
      attempts: entry.attempts + 1,
      lastAttemptAt: now,
    };
    this._save(state);
    out.attempts = entry.attempts + 1;

    let settlement = null;
    try {
      settlement = await this.regrant({ count: out.count, claim: { ...claim } });
    } catch (e) {
      this._failAttempt(out.count, `regrant_threw:${e.message}`, out, now);
      return out;
    }

    if (!settlement || typeof settlement !== "object") {
      this._failAttempt(out.count, "regrant_no_settlement", out, now);
      return out;
    }

    out.settlement = settlement;
    const classified = classifySettlement(settlement);
    this._record(out.count, settlement, now);

    if (classified.delivered === true) {
      out.ok = true;
      out.action = "delivered";
      out.reason = null;
      out.text = copy().delivered;
      return out;
    }

    if (classified.delivered === null) {
      // `already_settled`: a previous call handled it. Do not claim a win.
      out.action = "skip";
      out.reason = classified.reason || "already_settled";
      out.text = copy().terminal;
      return out;
    }

    out.action = "failed";
    out.reason = classified.reason || "not_delivered";
    // A partial landing discovered DURING retry must be escalated loudly.
    out.text = _mightHaveLanded(classified.reason) ? copy().needsHuman : copy().failed;
    return out;
  }

  /** One owner for the retryable->BLOCKED downgrade + its spoken text (Bible #9.1). */
  _speakVerdict(verdict) {
    // A retryable rung with no sink is BLOCKED, not retryable — say it plainly.
    const bucket = verdict.bucket === BUCKET_RETRYABLE && !this.regrant ? BUCKET_BLOCKED : verdict.bucket;
    return { bucket, text: bucket === BUCKET_BLOCKED ? copy().blocked : verdict.text };
  }

  /** Write the outcome into the W125 ledger so the panel speaks it. */
  _record(count, settlementOrVerdict, now) {
    try {
      if (!this.ledger) return null;
      if (typeof this.ledger.recordDelivery === "function") {
        const looksLikeSettlement =
          settlementOrVerdict &&
          (settlementOrVerdict.form !== undefined ||
            settlementOrVerdict.settled !== undefined ||
            settlementOrVerdict.needsReconcile !== undefined ||
            settlementOrVerdict.pendingCreditCents !== undefined);
        if (looksLikeSettlement) {
          return this.ledger.recordDelivery({ count, settlement: settlementOrVerdict, at: now });
        }
        return this.ledger.recordDelivery({ count, ...settlementOrVerdict, at: now });
      }
      return null;
    } catch (e) {
      logger.warn?.(`[MilestoneRegrant] ledger record failed: ${e.message}`);
      return null;
    }
  }

  /**
   * Retry everything due, once each. Never throws, never loops unbounded.
   */
  async drain(opts = {}) {
    const now = this._now(opts.now);
    const limit = Number.isFinite(opts.limit) ? opts.limit : 10;
    const plan = this.plan({ now });
    const results = [];
    for (const row of plan.due.slice(0, limit)) {
      const res = await this.attempt(row.count, { now, force: opts.force });
      results.push(res);
    }
    return {
      ok: true,
      tried: results.length,
      delivered: results.filter((r) => r.action === "delivered").length,
      failed: results.filter((r) => r.action === "failed").length,
      escalated: results.filter((r) => r.action === "escalate").length,
      blocked: results.filter((r) => r.action === "blocked").length,
      results,
      todos: plan.todos,
      remaining: plan.counts.due - results.length > 0 ? plan.counts.due - results.length : 0,
    };
  }

  /** Human sentence for one receipt. NEVER returns "". */
  describe(claim, opts = {}) {
    const c = copy();
    if (!claim || typeof claim !== "object") {
      return { bucket: BUCKET_NEEDS_HUMAN, text: c.orphan, count: 0 };
    }
    const count = toCount(claim.count) || 0;
    const retryAttempts = this._entry(this._load(), count).attempts;
    const verdict = this._viewOf(claim, retryAttempts);
    const { bucket, text } = this._speakVerdict(verdict);
    return { bucket, text: text || c.needsHuman, count, reason: verdict.reason };
  }

  getState() {
    const state = this._load();
    const plan = this.plan();
    return {
      version: state.version,
      file: this.file,
      entries: state.entries,
      lastUpdatedAt: state.lastUpdatedAt,
      counts: plan.counts,
      todos: plan.todos,
    };
  }

  /** Clear retry bookkeeping for one rung (used by tests / manual resolve). */
  _resetEntry(count) {
    const state = this._load();
    delete state.entries[String(count)];
    this._save(state);
    return true;
  }
}

// ---------------------------------------------------------------- singleton

let _shared = null;

function getSharedQueue(opts = {}) {
  if (!_shared || opts.fresh === true) {
    _shared = new MilestoneRegrantQueue(opts);
  } else {
    // Late-bound deps: the gate often wires the ledger after this is created.
    if (opts.ledger) _shared.ledger = opts.ledger;
    if (typeof opts.regrant === "function") _shared.regrant = opts.regrant;
  }
  return _shared;
}

function resetSharedQueue() {
  _shared = null;
  return true;
}

module.exports = {
  MilestoneRegrantQueue,
  getSharedQueue,
  resetSharedQueue,
  classifyReceipt,
  copy,
  MAX_ATTEMPTS,
  BASE_DELAY_MS,

  STATE_VERSION,
  FILE_NAME,
  BUCKET_RETRYABLE,
  BUCKET_NEEDS_HUMAN,
  BUCKET_BLOCKED,
  BUCKET_EXHAUSTED,
  BUCKET_TERMINAL,

  TODO_CREDS,
  TODO_NO_SINK,
};
