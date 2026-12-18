/**
 * YOY Developer: Referral Manager
 *
 * Every user is an agent. This module is the whole machine for that
 * (Launch Bible v2.0 §6):
 *
 *   - ONE stable share code per machine, plus a share link
 *       https://yoyai.io/r/<CODE>
 *     Attribution happens when the friend opens the link — the user never
 *     types an email address, because typing emails is where attribution dies
 *     (typos, "which address did they use?", impersonation).
 *   - TWO-SIDED REWARD: both sides get REFERRAL_BONUS_DAYS (14d).
 *     One-sided referral converts at K≈0.05; two-sided at K≈0.4-0.7, because
 *     the friend is now helping themselves, not doing the referrer a favour.
 *   - AWARD TRIGGER: the friend must COMPLETE THEIR FIRST DEEP TASK.
 *     Not "sign up". Sign-up-triggered rewards are farmed in an afternoon;
 *     first-deep-task means the friend actually had YOY touch their machine,
 *     which no fake account will ever do. This single rule kills ~90% of abuse.
 *   - SINGLE TIER ONLY (no multi-level commission).
 *     ACL s49 (referral selling) plus tax + payout complexity make multi-level
 *     a liability, and the maths doesn't need it: 100 → 30 → 9 → 3 dies by the
 *     fourth hop anyway. Instead we amplify with milestones (see MILESTONES).
 *
 * Architecture: LOCAL-FIRST. State lives beside the usage ledger; a pluggable
 * `sync` adapter pushes/pulls cross-machine events (Supabase later). If sync is
 * missing or broken the local engine still works — a referral system must never
 * be able to take down billing or the app.
 */

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const logger = require("../runtime/logger.js");
const { resolveAppDataDir } = require("./machine-identity.js");
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write.js");
const { REFERRAL_BONUS_DAYS, REFERRAL_YEARLY_CAP, DAY_MS } = require("./entitlements.js");

const STATE_VERSION = 1;
const FILE_NAME = "referral-state.json";
const DEFAULT_LINK_BASE = "https://yoyai.io/r";

/** Ambiguous glyphs removed so a code survives being read aloud or retyped. */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 6;

/** More than this many attributions from one IP in a day is suspicious. */
const MAX_SAME_IP_PER_DAY = 2;

/**
 * Milestone ladder — the "keep going" reward for genuine promoters.
 *
 * The first rung is DISPLAY ONLY (`bonus: false`): every successful referral
 * already pays REFERRAL_BONUS_DAYS, so paying it again at count 1 would hand
 * out 28 days for one friend. It stays in the ladder so the UI can say
 * "1 個 → 多 14 日" before the user has referred anyone.
 */
const MILESTONES = [
  { count: 1, label: "多 14 日全能力", days: 0, months: 0, bonus: false },
  { count: 3, label: "多 1 個月 Pro", days: 30, months: 1, bonus: true },
  { count: 10, label: "多 6 個月 Pro", days: 180, months: 6, bonus: true },
  { count: 20, label: "終身 Pro", days: null, months: null, lifetime: true, bonus: true },
];

function localDayKey(ts) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function yearKey(ts) {
  return String(new Date(ts).getFullYear());
}

/**
 * Stable, addressable id for one blocked (held-for-review) attribution.
 *
 * A friend code alone is not enough: the same code can be held twice on the
 * same day, and a support human must be able to release exactly one row.
 */
function blockedIdOf(entry = {}) {
  const code = normaliseCode(entry.friendCode) || String(entry.friendCode || "").toUpperCase();
  return `${code}@${String(entry.at || "")}`;
}


function _emptyState(now) {
  return {
    version: STATE_VERSION,
    code: null, // my share code
    createdAt: new Date(now).toISOString(),
    referredBy: null, // code of whoever brought ME (locked once set)
    referredByAt: null,
    welcomeClaimed: false, // did *I* receive my referee-side bonus
    pending: [], // friends attributed to me, not yet awarded
    awards: [], // friends I successfully referred (awarded)
    claimedMilestones: [], // milestone counts already paid out
    blocked: [], // audit trail of refused attributions
    lastUpdatedAt: new Date(now).toISOString(),
  };
}

/** Random, human-safe share code. */
function generateCode(randomFn) {
  const bytes = (randomFn || crypto.randomBytes)(CODE_LENGTH);
  let out = "";
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
}

/** Accept "abc123", " ABC-123 ", "https://yoyai.io/r/ABC123" → "ABC123". */
function normaliseCode(input) {
  if (typeof input !== "string") return null;
  let raw = input.trim();
  const slash = raw.lastIndexOf("/");
  if (slash >= 0) raw = raw.slice(slash + 1);
  raw = raw.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  if (raw.length !== CODE_LENGTH) return null;
  for (const ch of raw) {
    if (!CODE_ALPHABET.includes(ch)) return null;
  }
  return raw;
}

class ReferralManager {
  /**
   * @param {object} [opts]
   * @param {string} [opts.dir]                state directory (tests)
   * @param {string} [opts.linkBase]           share-link host
   * @param {() => number} [opts.clock]
   * @param {() => Buffer} [opts.randomFn]     deterministic bytes (tests)
   * @param {object} [opts.sync]               { pushAward, pullAwards } adapter
   * @param {(days:number)=>void} [opts.onBonus] called when I earn days
   */
  constructor(opts = {}) {
    this.storePath = opts.storePath || path.join(resolveAppDataDir(opts.dir, "Referral"), FILE_NAME);
    this.linkBase = (opts.linkBase || DEFAULT_LINK_BASE).replace(/\/+$/, "");
    this._clock = typeof opts.clock === "function" ? opts.clock : Date.now;
    this._randomFn = typeof opts.randomFn === "function" ? opts.randomFn : null;
    this.sync = opts.sync || null;
    this.onBonus = typeof opts.onBonus === "function" ? opts.onBonus : null;
    this._state = null;
  }

  // ---------------------------------------------------------------- state io

  _load() {
    if (this._state) return this._state;
    let parsed = null;
    try {
      parsed = JSON.parse(fs.readFileSync(this.storePath, "utf8"));
    } catch (e) {
      logger.debug?.(`[Referral] State unreadable, starting clean: ${e.message}`);
      parsed = null;
    }
    if (!parsed || parsed.version !== STATE_VERSION) {
      this._state = _emptyState(this._clock());
      return this._state;
    }
    this._state = {
      ..._emptyState(this._clock()),
      ...parsed,
      pending: Array.isArray(parsed.pending) ? parsed.pending : [],
      awards: Array.isArray(parsed.awards) ? parsed.awards : [],
      claimedMilestones: Array.isArray(parsed.claimedMilestones) ? parsed.claimedMilestones : [],
      blocked: Array.isArray(parsed.blocked) ? parsed.blocked : [],
    };
    return this._state;
  }

  _save() {
    const state = this._load();
    state.lastUpdatedAt = new Date(this._clock()).toISOString();
    try {
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
      writeJsonAtomicSync(this.storePath, state); // batch147: unique scratch + bounded EPERM/EACCES/EBUSY retry — a dropped award-ledger save could re-fire a one-shot report or drop an unpaid award
    } catch (e) {
      // A referral ledger that cannot be written must never crash the app.
      logger.warn?.(`[Referral] save failed: ${e.message}`);
    }
    return state;
  }

  // ---------------------------------------------------------------- identity

  /** My stable share code. Generated once, then permanent. */
  getCode() {
    const state = this._load();
    if (!state.code) {
      state.code = generateCode(this._randomFn);
      this._save();
      logger.info?.(`[Referral] Share code issued: ${state.code}`);
    }
    return state.code;
  }

  /** Full share link for the clipboard / share sheet. */
  getShareLink() {
    return `${this.linkBase}/${this.getCode()}`;
  }

  /**
   * The single sentence that makes the invite work. Two-sided reward is the
   * whole point — the friend reads a benefit for themselves, not a favour.
   */
  buildShareMessage() {
    return (
      `我用緊 YOY 呢個 AI agent，佢可以直接操作我部電腦幫我做嘢。` +
      `用我呢條 link 開帳號，你同我各得 ${REFERRAL_BONUS_DAYS} 日全能力免費用：` +
      this.getShareLink()
    );
  }

  // ------------------------------------------------------- referee (incoming)

  /**
   * Called once, when a friend's install carries a referral code from the
   * link. Locks the relationship permanently on first success.
   *
   * @param {object} input
   * @param {string} input.code        raw code or link
   * @param {string} [input.machineId] friend's machine id (self-referral guard)
   * @param {string} [input.selfMachineId]
   * @param {number} [input.now]
   * @returns {{ok:boolean, reason?:string, code?:string}}
   */
  attributeIncoming(input = {}) {
    const now = Number.isFinite(input.now) ? input.now : this._clock();
    const state = this._load();
    const code = normaliseCode(input.code);

    if (!code) return { ok: false, reason: "invalid_code" };
    if (state.referredBy) {
      return { ok: false, reason: state.referredBy === code ? "already_attributed" : "already_referred" };
    }
    if (code === state.code) return { ok: false, reason: "self_referral" };
    if (input.selfMachineId && input.machineId && input.machineId === input.selfMachineId) {
      return { ok: false, reason: "same_machine" };
    }

    state.referredBy = code;
    state.referredByAt = new Date(now).toISOString();
    this._save();
    logger.info?.(`[Referral] Attributed to ${code}`);
    return { ok: true, code };
  }

  getReferredBy() {
    return this._load().referredBy;
  }

  /**
   * Friend side: award MY welcome bonus the first time I complete a deep task.
   * Returns the award intent so the caller can also notify the referrer.
   *
   * @returns {{awarded:boolean, days:number, referrerCode:string|null, reason?:string}}
   */
  claimWelcomeBonus(input = {}) {
    const now = Number.isFinite(input.now) ? input.now : this._clock();
    const state = this._load();
    if (!state.referredBy) return { awarded: false, days: 0, referrerCode: null, reason: "not_referred" };
    if (state.welcomeClaimed) {
      return { awarded: false, days: 0, referrerCode: state.referredBy, reason: "already_claimed" };
    }
    state.welcomeClaimed = true;
    state.welcomeClaimedAt = new Date(now).toISOString();
    this._save();
    this._payBonus(REFERRAL_BONUS_DAYS);
    logger.info?.(`[Referral] Welcome bonus +${REFERRAL_BONUS_DAYS}d (from ${state.referredBy})`);
    return { awarded: true, days: REFERRAL_BONUS_DAYS, referrerCode: state.referredBy };
  }

  // ------------------------------------------------------ referrer (outgoing)

  /**
   * Referrer side: a friend I invited has just completed their first deep task.
   * Applies every anti-abuse rule, then pays me.
   *
   * @param {object} input
   * @param {string} input.friendCode     the friend's own code (unique per user)
   * @param {string} [input.ip]
   * @param {string} [input.friendMachineId]
   * @param {number} [input.now]
   * @returns {{awarded:boolean, reason?:string, days?:number, milestone?:object|null, totalAwards?:number}}
   */
  recordFriendCompletion(input = {}) {
    const now = Number.isFinite(input.now) ? input.now : this._clock();
    const state = this._load();
    const friendCode = normaliseCode(input.friendCode);

    if (!friendCode) return { awarded: false, reason: "invalid_friend_code" };
    if (friendCode === state.code) return { awarded: false, reason: "self_referral" };
    // A "friend" completing a task on MY machine is me with a second account.
    if (input.friendMachineId && input.selfMachineId && input.friendMachineId === input.selfMachineId) {
      return { awarded: false, reason: "same_machine" };
    }
    if (state.awards.some((a) => a.friendCode === friendCode)) {
      return { awarded: false, reason: "already_awarded" };
    }

    // Yearly cap — enough to be generous, not enough to become a job.
    const thisYear = yearKey(now);
    const awardsThisYear = state.awards.filter((a) => yearKey(a.awardedAt) === thisYear).length;
    if (awardsThisYear >= REFERRAL_YEARLY_CAP) {
      const heldAtCap = {
        friendCode,
        at: new Date(now).toISOString(),
        reason: "yearly_cap",
        friendMachineId: input.friendMachineId || null,
      };
      state.blocked.push(heldAtCap);
      this._save();
      this._pushReviewHold(heldAtCap);
      return { awarded: false, reason: "yearly_cap" };
    }

    // Same-IP farming. Second one in a day is accepted; third is held for review
    // rather than silently paid — our abuse cost is cents, a wrongly-refused
    // real user costs the whole relationship.
    const ip = typeof input.ip === "string" ? input.ip : null;
    if (ip) {
      const today = localDayKey(now);
      const sameIpToday = state.awards.filter((a) => a.ip === ip && localDayKey(a.awardedAt) === today).length;
      if (sameIpToday >= MAX_SAME_IP_PER_DAY) {
        const heldOnIp = {
          friendCode,
          ip,
          at: new Date(now).toISOString(),
          reason: "same_ip_review",
          friendMachineId: input.friendMachineId || null,
        };
        state.blocked.push(heldOnIp);
        this._save();
        this._pushReviewHold(heldOnIp);
        return { awarded: false, reason: "manual_review" };
      }
    }

    return this._grantAward({
      friendCode,
      ip,
      friendMachineId: input.friendMachineId || null,
      now,
    });
  }

  /**
   * THE ONE PAYOUT PATH (W131).
   *
   * Both a live award (recordFriendCompletion) and a human releasing a held
   * attribution (resolveBlocked → approve) must pay through exactly this code.
   * If the review path grew its own copy, a reviewed award could pay a
   * different number of days or skip a milestone than a normal one — the kind
   * of drift that turns support into guesswork.
   *
   * Guards live in the CALLERS: this method assumes the award is legitimate.
   *
   * @param {{friendCode:string, ip:?string, friendMachineId:?string, now:number}} input
   * @returns {object} exactly the shape recordFriendCompletion has always returned
   */
  _grantAward(input = {}) {
    const now = Number.isFinite(input.now) ? input.now : this._clock();
    const state = this._load();
    const friendCode = input.friendCode;
    const ip = typeof input.ip === "string" ? input.ip : null;

    const totalAwards = state.awards.length + 1;
    const milestone = this._milestoneFor(totalAwards, state);

    state.awards.push({
      friendCode,
      ip,
      friendMachineId: input.friendMachineId || null,
      awardedAt: new Date(now).toISOString(),
      days: REFERRAL_BONUS_DAYS,
      milestone: milestone ? milestone.count : null,
    });
    state.pending = state.pending.filter((p) => p.friendCode !== friendCode);

    let totalDays = REFERRAL_BONUS_DAYS;
    let milestoneDays = 0;
    if (milestone) {
      state.claimedMilestones.push(milestone.count);
      if (!milestone.lifetime && Number.isFinite(milestone.days)) {
        milestoneDays = milestone.days;
        totalDays += milestone.days;
      }
    }
    this._save();
    this._payBonus(totalDays);

    logger.info?.(`[Referral] Awarded +${totalDays}d for ${friendCode} (total ${totalAwards})`);
    this._pushToSync({ friendCode, awardedAt: now, days: totalDays });

    // Bible §6 ladder. `days` stays the FREE-tier entitlement — what a free user
    // actually spends, and what the onBonus hook already granted. The milestone
    // is ALSO reported structurally because a Pro user cannot spend days: the
    // payout layer turns "1 month Pro" into a $29 credit stacked on the award,
    // and rung 20 into a real lifetime grant.
    //
    // We describe the milestone here and let referral-payout decide the
    // currency there. That keeps this module plan-blind and billing-free
    // (Bible §9.6) — if Stripe/referral-payout breaks, referrals still pay days.
    return {
      awarded: true,
      days: totalDays,
      baseDays: REFERRAL_BONUS_DAYS,
      milestoneDays,
      milestoneMonths: milestone && Number.isFinite(milestone.months) ? milestone.months : 0,
      milestoneLifetime: Boolean(milestone?.lifetime),
      milestone: milestone || null,
      totalAwards,
    };
  }

  /**
   * Register a friend as pending (they opened the link but haven't finished a
   * task yet). Purely for UI ("1 個朋友仲未完成第一個任務").
   */
  addPending(input = {}) {
    const now = Number.isFinite(input.now) ? input.now : this._clock();
    const state = this._load();
    const friendCode = normaliseCode(input.friendCode);
    if (!friendCode || friendCode === state.code) return false;
    if (state.awards.some((a) => a.friendCode === friendCode)) return false;
    if (state.pending.some((p) => p.friendCode === friendCode)) return false;
    state.pending.push({
      friendCode,
      ip: typeof input.ip === "string" ? input.ip : null,
      attributedAt: new Date(now).toISOString(),
    });
    this._save();
    return true;
  }

  // --------------------------------------------------------------- milestones

  /**
   * Highest unclaimed milestone that carries a BONUS.
   * Rungs flagged `bonus: false` are already covered by the per-referral
   * award, so they are skipped here (but still shown by getNextMilestone).
   */
  _milestoneFor(totalAwards, state) {
    const claimed = new Set(state.claimedMilestones || []);
    let hit = null;
    for (const m of MILESTONES) {
      if (!m.bonus) continue;
      if (totalAwards >= m.count && !claimed.has(m.count)) hit = m;
    }
    return hit;
  }

  /** Next milestone still ahead — used by the UI to dangle the carrot. */
  getNextMilestone() {
    const state = this._load();
    const claimed = new Set(state.claimedMilestones || []);
    const total = state.awards.length;
    for (const m of MILESTONES) {
      if (total < m.count && !claimed.has(m.count)) {
        return { ...m, remaining: m.count - total };
      }
    }
    return null;
  }

  // ------------------------------------------------------------------ payout

  _payBonus(days) {
    if (!Number.isFinite(days) || days <= 0) return;
    if (this.onBonus) {
      try {
        this.onBonus(days);
      } catch (e) {
        logger.warn?.(`[Referral] onBonus hook failed: ${e.message}`);
      }
    }
  }

  _pushToSync(payload) {
    if (!this.sync || typeof this.sync.pushAward !== "function") return;
    Promise.resolve()
      .then(() => this.sync.pushAward(payload))
      .catch((e) => logger.warn?.(`[Referral] sync push failed (will retry): ${e.message}`));
  }

  /**
   * W132 — mirror ONE held attribution to the cloud so the review queue
   * outlives the machine that created it.
   *
   * The referrer code is THIS machine's own code (recordFriendCompletion runs
   * on the referrer's install), while `friendCode` is the friend's own code —
   * the cloud row is keyed by the referrer plus the friend's machine id.
   *
   * Best-effort by contract: a cloud miss can never change the local hold, and
   * never throws into the award path (Bible §9.6 — the referral layer stays
   * independent).
   */
  _pushReviewHold(entry) {
    if (!this.sync || typeof this.sync.pushReviewHold !== "function") return;
    const state = this._load();
    Promise.resolve()
      .then(() =>
        this.sync.pushReviewHold({
          referrerCode: state.code,
          referredMachineId: entry.friendMachineId || null,
          reason: entry.reason,
          at: entry.at,
        }),
      )
      .catch((e) => logger.warn?.(`[Referral] review hold sync failed: ${e.message}`));
  }

  /**
   * W132 — mirror the human verdict for a held award.
   * approve carries the days actually paid (from _grantAward); deny carries none.
   */
  _pushReviewResolution(entry, decision, days) {
    if (!this.sync || typeof this.sync.pushReviewResolution !== "function") return;
    const state = this._load();
    Promise.resolve()
      .then(() =>
        this.sync.pushReviewResolution({
          referrerCode: state.code,
          referredMachineId: entry?.friendMachineId || null,
          decision,
          days,
          at: this._clock(),
        }),
      )
      .catch((e) => logger.warn?.(`[Referral] review resolution sync failed: ${e.message}`));
  }

  // -------------------------------------------------------------------- stats

  /**
   * ISO timestamp of the newest award this machine received, or null.
   *
   * Feeds the renderer's "right after a reward" self-promote placement
   * (Bible §7). Deliberately additive: getStats() keeps its exact shape so
   * no existing consumer can break.
   */
  getLastAwardedAt() {
    try {
      const state = this._load();
      const awards = Array.isArray(state.awards) ? state.awards : [];
      let newest = null;
      for (const award of awards) {
        const ts = Date.parse(award?.awardedAt);
        if (Number.isFinite(ts) && (newest === null || ts > newest)) {
          newest = ts;
        }
      }
      return newest === null ? null : new Date(newest).toISOString();
    } catch (e) {
      // Additive helper: a corrupt ledger must degrade to "no award yet", never
      // break the renderer placement. Bounded: single line, message only.
      logger.debug(`[Referral] getLastAwardedAt unreadable: ${e?.message}`);
      return null;
    }
  }

  getStats(now = this._clock()) {
    const state = this._load();
    const thisYear = yearKey(now);
    const awardsThisYear = state.awards.filter((a) => yearKey(a.awardedAt) === thisYear).length;
    return {
      code: this.getCode(),
      link: this.getShareLink(),
      totalAwards: state.awards.length,
      awardsThisYear,
      yearlyCap: REFERRAL_YEARLY_CAP,
      capRemaining: Math.max(0, REFERRAL_YEARLY_CAP - awardsThisYear),
      pendingCount: state.pending.length,
      daysEarned: state.awards.reduce((sum, a) => sum + (a.days || 0), 0),
      referredBy: state.referredBy,
      welcomeClaimed: state.welcomeClaimed,
      nextMilestone: this.getNextMilestone(),
      // W122: the ladder itself, so the renderer can paint rungs it did not
      // invent. Additive only — every pre-existing key keeps its exact shape
      // (Bible 9.6: the referral layer must never be able to disable billing).
      milestones: MILESTONES.map((m) => ({ ...m })),
      claimedMilestones: Array.isArray(state.claimedMilestones) ? state.claimedMilestones.slice() : [],
      blockedCount: state.blocked.length,
      // W131 — the review queue is only useful if a human can tell "needs me"
      // apart from "already handled". Additive keys only; every pre-existing
      // key keeps its exact shape (Bible §9.6).
      reviewPendingCount: state.blocked.filter((b) => !b.resolvedAt).length,
      reviewResolvedCount: state.blocked.filter((b) => Boolean(b.resolvedAt)).length,
    };
  }

  /** Full ledger for the account screen / support. */
  getLedger() {
    const state = this._load();
    return {
      awards: state.awards.slice(),
      pending: state.pending.slice(),
      claimedMilestones: state.claimedMilestones.slice(),
      blocked: state.blocked.slice(),
    };
  }

  // ------------------------------------------------- review queue (§6 anti-abuse)

  /**
   * The anti-abuse review queue — Bible §6: ">2 per IP per day → manual review".
   *
   * THE DEFECT THIS FIXES (W131):
   *   recordFriendCompletion() has always pushed a row into `state.blocked` with
   *   reason "same_ip_review" and returned `{ awarded:false, reason:"manual_review" }`.
   *   referral-notifier then told the referrer, in words: "呢個推薦需要人手審核,
   *   我哋會盡快處理。你嘅獎賞唔會消失。" ("a human will review it, it won't
   *   disappear.")
   *
   *   Nothing ever read `state.blocked`. There was no list API, no resolve API,
   *   no IPC, no UI. So the award could never be paid, and the sentence above was
   *   a promise the product had no mechanism to keep — precisely the silence
   *   Bible §9.1 forbids and the same class of bug W124/W125 killed.
   *
   * Read-only. No pricing, no plan knowledge (Bible §9.6).
   *
   * @param {{includeResolved?:boolean}} [opts]
   * @returns {Array<object>} newest first
   */
  listBlocked(opts = {}) {
    const state = this._load();
    const includeResolved = opts && opts.includeResolved === true;
    const queue = [];
    for (const entry of state.blocked) {
      const resolved = Boolean(entry.resolvedAt);
      if (resolved && !includeResolved) continue;
      queue.push({
        id: blockedIdOf(entry),
        friendCode: normaliseCode(entry.friendCode) || entry.friendCode || null,
        at: entry.at || null,
        reason: entry.reason || "unknown",
        ip: entry.ip || null,
        resolved,
        decision: entry.decision || null,
        resolvedAt: entry.resolvedAt || null,
      });
    }
    // Newest first: support works the freshest complaint first.
    queue.sort((a, b) => String(b.at || "").localeCompare(String(a.at || "")));
    return queue;
  }

  /**
   * Resolve ONE held attribution. This is the "manual" in manual review.
   *
   * approve → pays through the SAME path as a live award (_grantAward), so a
   *           reviewed award can never pay a different amount than a normal
   *           one. ONLY the same-IP hold is lifted. Every other guard still
   *           applies: self-referral, same-machine, already-awarded, yearly cap.
   *           A friend genuinely at the cap is refused again — honestly.
   * deny    → never pays, keeps the audit trail, and can never be reviewed twice.
   *
   * @param {object} input
   * @param {string} [input.id]          from listBlocked()
   * @param {string} [input.friendCode]  fallback addressing
   * @param {"approve"|"deny"} input.decision
   * @param {number} [input.now]
   * @param {string} [input.selfMachineId]
   * @param {string} [input.friendMachineId]
   * @returns {object} never throws; `resolved` says whether the row changed
   */
  resolveBlocked(input = {}) {
    const now = Number.isFinite(input.now) ? input.now : this._clock();
    const state = this._load();
    const decision = String(input.decision || "").toLowerCase();
    if (decision !== "approve" && decision !== "deny") {
      return { resolved: false, reason: "invalid_decision" };
    }

    const wantedId = typeof input.id === "string" && input.id ? input.id : null;
    const wantedCode = normaliseCode(input.friendCode);
    let entry = null;
    if (wantedId) {
      for (const candidate of state.blocked) {
        if (blockedIdOf(candidate) === wantedId) {
          entry = candidate;
          break;
        }
      }
    }
    if (!entry && wantedCode) {
      // Fall back to the NEWEST unresolved row for that code.
      for (let i = state.blocked.length - 1; i >= 0; i -= 1) {
        const candidate = state.blocked[i];
        if (candidate.resolvedAt) continue;
        if (normaliseCode(candidate.friendCode) === wantedCode) {
          entry = candidate;
          break;
        }
      }
    }
    if (!entry) return { resolved: false, reason: "not_found" };
    if (entry.resolvedAt) {
      return { resolved: false, reason: "already_resolved", decision: entry.decision || null };
    }

    const friendCode = normaliseCode(entry.friendCode) || null;

    if (decision === "deny") {
      entry.resolvedAt = new Date(now).toISOString();
      entry.decision = "denied";
      this._save();
      this._pushReviewResolution(entry, "deny", 0);
      logger.info?.(`[Referral] Review DENIED for ${friendCode || "unknown"}`);
      return { resolved: true, decision: "denied", friendCode, reason: "denied", awarded: false };
    }

    // ---- approve: lift ONLY the IP hold; every other guard still runs -----
    if (!friendCode) return { resolved: false, reason: "invalid_friend_code" };
    if (friendCode === state.code) return { resolved: false, reason: "self_referral" };
    if (input.friendMachineId && input.selfMachineId && input.friendMachineId === input.selfMachineId) {
      return { resolved: false, reason: "same_machine" };
    }
    if (state.awards.some((a) => a.friendCode === friendCode)) {
      return { resolved: false, reason: "already_awarded" };
    }
    const thisYear = yearKey(now);
    const awardsThisYear = state.awards.filter((a) => yearKey(a.awardedAt) === thisYear).length;
    if (awardsThisYear >= REFERRAL_YEARLY_CAP) {
      // Still capped after human review: refuse again, never pay past the cap.
      return { resolved: false, reason: "yearly_cap" };
    }

    const award = this._grantAward({
      friendCode,
      ip: entry.ip || null,
      friendMachineId: input.friendMachineId || null,
      now,
    });

    // Mark AFTER paying: if the payout threw, the row stays reviewable.
    entry.resolvedAt = new Date(now).toISOString();
    entry.decision = "approved";
    this._save();
    this._pushReviewResolution(entry, "approve", award.days);
    logger.info?.(`[Referral] Review APPROVED for ${friendCode} — +${award.days}d`);

    return { resolved: true, decision: "approved", friendCode, reason: "awarded", ...award };
  }

  /** Cantonese one-liner for the share panel. */
  describeStats(now) {
    const s = this.getStats(now);
    if (s.totalAwards === 0) return "推薦一個朋友，你同佢各得 14 日";
    const parts = [`你已成功推薦 ${s.totalAwards} 個朋友`];
    if (s.nextMilestone) {
      parts.push(`再 ${s.nextMilestone.remaining} 個 → ${s.nextMilestone.label}`);
    }
    return parts.join(" · ");
  }

  /** Test helper — forget cached state so the file is re-read. */
  _reload() {
    this._state = null;
    return this._load();
  }
}

module.exports = {
  ReferralManager,
  normaliseCode,
  blockedIdOf,
  generateCode,
  MILESTONES,
  MAX_SAME_IP_PER_DAY,
  FILE_NAME,
  DAY_MS,
};
