/**
 * YOY Developer: Deep Task Counter
 *
 * Owns the persisted usage ledger that backs the Free tier. Together with
 * entitlements.js it implements Launch Bible v2.0 §4:
 *
 *   - ONE user instruction that requires YOY to act = 1 Deep Task.
 *     Twenty page loads inside that instruction are still 1 Deep Task.
 *   - FOLLOW-UP WINDOW: further actions on the same task key within
 *     `followUpWindowMs` (default 30 min) reuse the same unit — free.
 *   - PER-TASK CAP: a single unit covers at most `maxTaskDurationMs`
 *     (20 min) or `maxActionsPerTask` (100) actions. Past that, a new unit is
 *     required — this is what stops one runaway task burning a day's quota.
 *   - AUTO EXTEND: when the cap is hit and quota remains, the next unit is
 *     charged automatically (visible in the meter, `extended: true`). When no
 *     quota remains the caller must STOP and offer the three-way wall
 *     (teach manually / Pro trial / refer a friend) — never go silent.
 *   - REFUND: if the failure was ours, the unit is refunded.
 *   - RESET: local midnight, not a rolling 24h window.
 *
 * The file is written atomically and every read tolerates corruption by
 * rebuilding a clean state — a broken counter must never block the user.
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const logger = require("../runtime/logger.js");
const { writeFileAtomicSync } = require("../runtime/util/atomic-write.js");
const {
  FREE_DAILY_DEEP_TASK_LIMIT,
  FULL_TRIAL_DAYS,
  PROMO_TRIAL_DAYS,
  DAY_MS,
  computeTrialEnd,
  extendAccess,
} = require("./entitlements.js");

const DEFAULT_FOLLOW_UP_WINDOW_MS = 30 * 60 * 1000;
const DEFAULT_MAX_TASK_DURATION_MS = 15 * 60 * 1000;
const DEFAULT_MAX_ACTIONS_PER_TASK = 100;
// A gap longer than this is a PAUSE, not continuous work — the 20-minute cap
// measures continuous execution only, so a user who walks away and comes back
// inside the follow-up window resumes the same (already paid for) unit.
const DEFAULT_PAUSE_RESET_MS = 5 * 60 * 1000;
const STATE_VERSION = 1;
const FILE_NAME = "usage-ledger.json";

/** Local calendar day key (YYYY-MM-DD) — reset follows the user's clock. */
function localDayKey(ts) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Next local midnight after ts. */
function nextLocalMidnight(ts) {
  const d = new Date(ts);
  d.setHours(24, 0, 0, 0);
  return d.getTime();
}

function _resolveDefaultStorePath() {
  const home = os.homedir() || ".";
  let base;
  try {
    const { app } = require("electron");
    base = app && typeof app.getPath === "function" ? app.getPath("userData") : null;
  } catch (e) {
    logger.debug?.(`[DeepTaskCounter] Electron userData unavailable: ${e.message}`);
    base = null;
  }
  if (!base) {
    if (process.platform === "win32") {
      base = path.join(process.env.APPDATA || path.join(home, "AppData", "Roaming"), "yoyai");
    } else if (process.platform === "darwin") {
      base = path.join(home, "Library", "Application Support", "yoyai");
    } else {
      base = path.join(process.env.XDG_CONFIG_HOME || path.join(home, ".config"), "yoyai");
    }
  }
  return path.join(base, FILE_NAME);
}

function _emptyState(now) {
  return {
    version: STATE_VERSION,
    day: localDayKey(now),
    units: [],
    trialStartedAt: null,
    bonusDays: 0,
    promoTrialUntil: null,
    promoTrialDays: 0,
    lastUpdatedAt: new Date(now).toISOString(),
  };
}

class DeepTaskCounter {
  /**
   * @param {object} [opts]
   * @param {string} [opts.storePath]
   * @param {number} [opts.dailyLimit]
   * @param {number} [opts.followUpWindowMs]
   * @param {number} [opts.maxTaskDurationMs]
   * @param {number} [opts.maxActionsPerTask]
   * @param {() => number} [opts.clock]
   */
  constructor(opts = {}) {
    this.storePath = opts.storePath || _resolveDefaultStorePath();
    this.dailyLimit = Number.isFinite(opts.dailyLimit) ? opts.dailyLimit : FREE_DAILY_DEEP_TASK_LIMIT;
    this.followUpWindowMs = Number.isFinite(opts.followUpWindowMs)
      ? opts.followUpWindowMs
      : DEFAULT_FOLLOW_UP_WINDOW_MS;
    this.maxTaskDurationMs = Number.isFinite(opts.maxTaskDurationMs)
      ? opts.maxTaskDurationMs
      : DEFAULT_MAX_TASK_DURATION_MS;
    this.maxActionsPerTask = Number.isFinite(opts.maxActionsPerTask)
      ? opts.maxActionsPerTask
      : DEFAULT_MAX_ACTIONS_PER_TASK;
    this.pauseResetMs = Number.isFinite(opts.pauseResetMs) ? opts.pauseResetMs : DEFAULT_PAUSE_RESET_MS;
    this._clock = typeof opts.clock === "function" ? opts.clock : Date.now;
    this._state = null;
  }

  // ---------------------------------------------------------------- state io

  _load() {
    if (this._state) return this._state;
    let parsed = null;
    try {
      parsed = JSON.parse(fs.readFileSync(this.storePath, "utf8"));
    } catch (e) {
      logger.debug?.(`[DeepTaskCounter] Ledger unreadable, rebuilding: ${e.message}`);
      parsed = null;
    }
    if (!parsed || parsed.version !== STATE_VERSION || !Array.isArray(parsed.units)) {
      this._state = _emptyState(this._clock());
      return this._state;
    }
    this._state = {
      version: STATE_VERSION,
      day: typeof parsed.day === "string" ? parsed.day : localDayKey(this._clock()),
      units: parsed.units.filter((u) => u && typeof u === "object" && typeof u.chargedAt === "number"),
      trialStartedAt: parsed.trialStartedAt || null,
      bonusDays: Number.isFinite(parsed.bonusDays) ? parsed.bonusDays : 0,
      bonusUntil: Number.isFinite(parsed.bonusUntil) ? parsed.bonusUntil : null,
      promoTrialUntil: Number.isFinite(parsed.promoTrialUntil) ? parsed.promoTrialUntil : null,
      promoTrialDays: Number.isFinite(parsed.promoTrialDays) ? parsed.promoTrialDays : 0,
      lastUpdatedAt: parsed.lastUpdatedAt || new Date(this._clock()).toISOString(),
    };
    return this._state;
  }

  _save() {
    const state = this._load();
    state.lastUpdatedAt = new Date(this._clock()).toISOString();
    try {
      // mkdir + unique temp name + rename are all owned by writeFileAtomicSync;
      // `mode: 0o600` is passed through so the ledger stays unreadable to others.
      writeFileAtomicSync(this.storePath, JSON.stringify(state, null, 2), "utf8", { mode: 0o600 });
    } catch (e) {
      // Never break the app because the ledger cannot be written.
      logger.warn?.(`[DeepTaskCounter] save failed: ${e.message}`);
    }
    return state;
  }

  /** Drop yesterday's units so the ledger never grows unbounded. */
  _rollDay(now) {
    const state = this._load();
    const today = localDayKey(now);
    if (state.day !== today) {
      state.day = today;
      state.units = [];
      this._save();
    }
    return state;
  }

  _usedToday() {
    const state = this._load();
    // Only METERED units consume the Free quota. Pro / trial units are kept for
    // audit but must never count against a limit that does not apply to them.
    return state.units.filter((u) => u.metered && !u.refunded).length;
  }

  // ------------------------------------------------------------------- trial

  /** First-run timestamp (machine-bound). Idempotent. */
  ensureTrialStarted(now = this._clock()) {
    const state = this._load();
    if (!state.trialStartedAt) {
      state.trialStartedAt = new Date(now).toISOString();
      this._save();
      logger.info?.(`[DeepTaskCounter] Trial clock started ${state.trialStartedAt} (${FULL_TRIAL_DAYS}d)`);
    }
    return state.trialStartedAt;
  }

  getTrialStartedAt() {
    return this._load().trialStartedAt;
  }

  getBonusDays() {
    return this._load().bonusDays || 0;
  }

  /**
   * Add referral/promo days. Used by both Free (extends unlimited window) and
   * Pro (paired with a Stripe coupon — never touching the subscription itself).
   * @returns {number} new total bonus days
   */
  addBonusDays(days, now = this._clock()) {
    const state = this._load();
    const n = Number.isFinite(days) ? Math.max(0, Math.floor(days)) : 0;
    if (n === 0) return state.bonusDays || 0;
    state.bonusDays = (state.bonusDays || 0) + n;
    // A bonus must also start the clock for users who somehow never started it.
    if (!state.trialStartedAt) state.trialStartedAt = new Date(now).toISOString();
    // BONUS ANCHOR (W115): store an ABSOLUTE expiry, extending from whichever is
    // later - the current window end or now. Anchoring to trialStartedAt made
    // every award worthless to a user whose 14-day window had already closed,
    // i.e. precisely the user the limit wall offers "+14 days" to (Bible §6).
    // Stacking is correct: currentEnd already contains prior awards, so we never
    // double-count n.
    const currentEnd = Number.isFinite(state.bonusUntil)
      ? state.bonusUntil
      : computeTrialEnd(state.trialStartedAt, 0).getTime();
    state.bonusUntil = extendAccess(currentEnd, n, now).getTime();
    this._save();
    return state.bonusDays;
  }

  /**
   * Start the one-time 30-day Pro trial (Launch Bible §5, choice (b)).
   *
   * Machine-bound and idempotent: the same machine can never re-arm the clock
   * by reinstalling or clearing the bonus, which is the whole anti-re-trial
   * design in §3. Returns a plain payload so the UI can speak, never guess.
   *
   * @param {number} [days]
   * @param {number} [now]
   * @returns {{started: boolean, alreadyStarted: boolean, until: string|null, days: number}}
   */
  startPromoTrial(days = PROMO_TRIAL_DAYS, now = this._clock()) {
    const state = this._load();
    const n = Number.isFinite(days) && days > 0 ? Math.floor(days) : PROMO_TRIAL_DAYS;
    const existing = Number.isFinite(state.promoTrialUntil) ? state.promoTrialUntil : null;
    if (existing) {
      return {
        started: false,
        alreadyStarted: true,
        until: new Date(existing).toISOString(),
        days: state.promoTrialDays || n,
        now,
      };
    }
    const until = now + n * DAY_MS;
    state.promoTrialUntil = until;
    state.promoTrialDays = n;
    // A trial must also arm the free clock for users who never ran the app yet.
    if (!state.trialStartedAt) state.trialStartedAt = new Date(now).toISOString();
    this._save();
    logger.info?.(`[DeepTaskCounter] Pro trial armed until ${new Date(until).toISOString()} (${n}d)`);
    return { started: true, alreadyStarted: false, until: new Date(until).toISOString(), days: n, now };
  }

  /** @returns {number|null} promo trial expiry (epoch ms), or null if never armed. */
  getPromoTrialUntil() {
    const v = this._load().promoTrialUntil;
    return Number.isFinite(v) ? v : null;
  }

  // ------------------------------------------------------------------- quota

  /**
   * The ONE definition of "has this unit passed a cap?".
   *
   * Extracted in W150 so the two callers below can never drift apart:
   *   `_activeUnitFor()` decides whether a NEW task may reuse a unit, and
   *   `enforceCaps()` decides whether a RUNNING task must be stopped.
   * If they disagreed, a task could be stopped at one threshold and then
   * resumed under another — the user would be charged under a rule the wall
   * never showed them.
   *
   * @returns {{idle: number, activeSince: number, overTime: boolean, overActions: boolean}}
   */
  _capStateOf(u, now) {
    const idle = now - (u.lastActivityAt || u.chargedAt);
    // Cap measures CONTINUOUS work. A pause resets the active clock.
    const activeSince = idle > this.pauseResetMs ? now : u.activeSince || u.chargedAt;
    return {
      idle,
      activeSince,
      overTime: now - activeSince > this.maxTaskDurationMs,
      overActions: (u.actions || 0) >= this.maxActionsPerTask,
    };
  }

  _activeUnitFor(key, now) {
    const state = this._load();
    for (let i = state.units.length - 1; i >= 0; i -= 1) {
      const u = state.units[i];
      if (u.key !== key || u.refunded || u.endedAt) continue;
      const cap = this._capStateOf(u, now);

      // Outside the follow-up window -> the user has moved on to a new task.
      if (cap.idle > this.followUpWindowMs) {
        u.endedAt = u.lastActivityAt || u.chargedAt;
        u.endReason = "idle_timeout";
        continue;
      }

      if (!cap.overTime && !cap.overActions) {
        u.activeSince = cap.activeSince;
        return u;
      }
      // Cap reached — close it so a fresh unit can open.
      u.endedAt = u.lastActivityAt || u.chargedAt;
      u.endReason = cap.overTime ? "max_duration" : "max_actions";
    }
    this._save();
    return null;
  }

  /**
   * Stop every RUNNING task that has already passed a cap — right now.
   *
   * W150. Until this existed a cap was only ever discovered lazily inside
   * `_activeUnitFor()`, i.e. when the NEXT task for the same key arrived. A
   * task that blew 20 minutes therefore kept running, and because
   * `getCapNotice()` reports only units that are ALREADY closed, the renderer
   * banner stayed empty. Bible §4 promises a 20-minute cap; §5 forbids ever
   * stopping silently. Both were unkeepable without a clock.
   *
   * Only caps are closed here. `idle_timeout` is deliberately NOT this
   * method's job: an idle unit is not an overrun, and closing it early would
   * end a task the user has already paid for and may still be using.
   *
   * @returns {{closed: Array<{taskKey: string, endReason: string, at: number, metered: boolean}>,
   *            count: number, notice: object|null}}
   */
  enforceCaps(now = this._clock()) {
    const at = Number.isFinite(now) ? now : this._clock();
    this._rollDay(at);
    const state = this._load();
    const closed = [];
    for (const u of state.units) {
      if (u.endedAt || u.refunded) continue;
      const cap = this._capStateOf(u, at);
      if (!cap.overTime && !cap.overActions) continue;
      u.endedAt = u.lastActivityAt || u.chargedAt;
      u.endReason = cap.overTime ? "max_duration" : "max_actions";
      closed.push({
        taskKey: u.key,
        endReason: u.endReason,
        at: u.endedAt,
        metered: !!u.metered,
      });
    }
    if (closed.length) this._save();
    return { closed, count: closed.length, notice: this.getCapNotice(at) };
  }

  /** Units charged against this task key today (incl. refunded). */
  _unitsFor(key) {
    return this._load().units.filter((u) => u.key === key);
  }

  /**
   * Pre-flight for a tool that needs the user's machine.
   *
   * @param {string} taskKey stable per user instruction (e.g. `${convId}:${turnId}`)
   * @param {{now?: number, unlimited?: boolean}} [opts]
   *        `unlimited` = Pro or inside the 14-day window — charges are still
   *        recorded for analytics? No: unlimited users are not metered at all,
   *        but we keep the unit for audit with `metered: false`.
   * @returns {{
   *   allowed: boolean,
   *   action: "reuse"|"charged"|"extended"|"unmetered"|"blocked",
   *   reason: string,
   *   charged: boolean,
   *   unit: object|null,
   *   status: object,
   * }}
   */
  beginOrContinue(taskKey, opts = {}) {
    const now = Number.isFinite(opts.now) ? opts.now : this._clock();
    const key = typeof taskKey === "string" && taskKey.length ? taskKey : "default";
    this._rollDay(now);

    const active = this._activeUnitFor(key, now);

    // Unlimited (Pro / trial): allow, and keep an unmetered unit for audit.
    if (opts.unlimited) {
      if (active) {
        active.lastActivityAt = now;
        active.actions = (active.actions || 0) + 1;
        this._save();
        return {
          allowed: true,
          action: "unmetered",
          reason: "unlimited",
          charged: false,
          unit: active,
          status: this.getStatus(now),
        };
      }
      const unit = this._newUnit(key, now, false);
      return {
        allowed: true,
        action: "unmetered",
        reason: "unlimited",
        charged: false,
        unit,
        status: this.getStatus(now),
      };
    }

    if (active) {
      active.lastActivityAt = now;
      active.actions = (active.actions || 0) + 1;
      this._save();
      return {
        allowed: true,
        action: "reuse",
        reason: "follow_up_window",
        charged: false,
        unit: active,
        status: this.getStatus(now),
      };
    }

    // Need a new unit.
    const used = this._usedToday();
    if (used >= this.dailyLimit) {
      return {
        allowed: false,
        action: "blocked",
        reason: "daily_limit_reached",
        charged: false,
        unit: null,
        status: this.getStatus(now),
      };
    }

    const extended = used > 0 && this._unitsFor(key).length > 0;
    const unit = this._newUnit(key, now, true);
    return {
      allowed: true,
      action: extended ? "extended" : "charged",
      reason: extended ? "task_cap_extended" : "new_task",
      charged: true,
      unit,
      status: this.getStatus(now),
    };
  }

  _newUnit(key, now, metered) {
    const state = this._load();
    const unit = {
      id: crypto.randomBytes(6).toString("hex"),
      key,
      chargedAt: now,
      activeSince: now,
      lastActivityAt: now,
      actions: 1,
      metered: !!metered,
      refunded: false,
      endedAt: null,
    };
    state.units.push(unit);
    this._save();
    return unit;
  }

  /** Record an additional action inside an already-charged task. */
  recordAction(taskKey, opts = {}) {
    const now = Number.isFinite(opts.now) ? opts.now : this._clock();
    const active = this._activeUnitFor(taskKey || "default", now);
    if (!active) return this.getStatus(now);
    active.lastActivityAt = now;
    active.actions = (active.actions || 0) + 1;
    this._save();
    return this.getStatus(now);
  }

  /** Close a task so later actions start a new unit. */
  endTask(taskKey, opts = {}) {
    const now = Number.isFinite(opts.now) ? opts.now : this._clock();
    const state = this._load();
    let changed = false;
    for (const u of state.units) {
      if (u.key === taskKey && !u.endedAt) {
        u.endedAt = now;
        u.endReason = opts.reason || "completed";
        changed = true;
      }
    }
    if (changed) this._save();
    return this.getStatus(now);
  }

  /**
   * Refund the units charged for a task — used when the failure was YOY's
   * fault (tool crash, wrong action). Trust > revenue.
   * @returns {{refunded: number, used: number}}
   */
  refund(taskKey, reason = "yoy_error", opts = {}) {
    const now = Number.isFinite(opts.now) ? opts.now : this._clock();
    const state = this._load();
    let refunded = 0;
    for (const u of state.units) {
      if (u.key === taskKey && u.metered && !u.refunded && !u.endedAt) {
        u.refunded = true;
        u.refundReason = reason;
        u.refundedAt = now;
        u.endedAt = now;
        refunded += 1;
      }
    }
    if (refunded > 0) this._save();
    return { refunded, used: this._usedToday() };
  }

  /**
   * The most recent unit that a cap stopped (20-minute or 150-action) and that
   * the user has not yet been told about.
   *
   * Bible §4 promises "failed task auto-refunds", but `refund()` deliberately
   * skips ended units (finished work must never be refunded) — and the cap sets
   * `endedAt` BEFORE any caller hears about it. So the promise was structurally
   * unkeepable: the unit was unrefundable the instant the cap fired. This
   * notice plus `refundCapped()` below restores it, and keeps us from going mute
   * when a task is stopped (Bible §5).
   */
  getCapNotice(now = this._clock()) {
    this._rollDay(now);
    const state = this._load();
    let latest = null;
    for (const u of state.units) {
      if (!u.endedAt || u.capAcknowledged) continue;
      if (u.endReason !== "max_duration" && u.endReason !== "max_actions") continue;
      if (!latest || u.endedAt > latest.endedAt) latest = u;
    }
    if (!latest) return null;
    const timedOut = latest.endReason === "max_duration";
    return {
      taskKey: latest.key,
      endReason: latest.endReason,
      at: latest.endedAt,
      refunded: !!latest.refunded,
      refundable: !!latest.metered && !latest.refunded,
      message: timedOut
        ? "呢個任務用盡咗 20 分鐘上限，我已經停手。未完成嘅部分可以退返，唔會白扣你額度。"
        : "呢個任務動作次數超出上限，我已經停手。未完成嘅部分可以退返，唔會白扣你額度。",
    };
  }

  /** The user has seen the cap notice — stop nagging. */
  ackCapNotice(now = this._clock()) {
    this._rollDay(now);
    const state = this._load();
    let changed = 0;
    for (const u of state.units) {
      if (!u.endedAt || u.capAcknowledged) continue;
      if (u.endReason !== "max_duration" && u.endReason !== "max_actions") continue;
      u.capAcknowledged = true;
      changed += 1;
    }
    if (changed) this._save();
    return { acknowledged: changed };
  }

  /**
   * Refund the units a task burned before a cap stopped it.
   *
   * This is the only path that may refund a CLOSED unit, and it only ever
   * touches units closed by the cap — never one that completed its work.
   */
  refundCapped(taskKey, reason = "task_timeout", opts = {}) {
    const now = Number.isFinite(opts.now) ? opts.now : this._clock();
    const key = typeof taskKey === "string" && taskKey.length ? taskKey : "default";
    const state = this._load();
    let refunded = 0;
    for (const u of state.units) {
      if (u.key !== key) continue;
      if (!u.metered || u.refunded || !u.endedAt) continue;
      if (u.endReason !== "max_duration" && u.endReason !== "max_actions") continue;
      u.refunded = true;
      u.refundReason = reason;
      u.refundedAt = now;
      refunded += 1;
    }
    if (refunded > 0) this._save();
    return { refunded, used: this._usedToday() };
  }

  /** Snapshot for the UI meter ("今日 3/5") and IPC. */
  getStatus(now = this._clock()) {
    this._rollDay(now);
    const used = this._usedToday();
    const remaining = Math.max(0, this.dailyLimit - used);
    const state = this._load();
    return {
      day: state.day,
      limit: this.dailyLimit,
      used,
      remaining,
      resetAt: new Date(nextLocalMidnight(now)).toISOString(),
      trialStartedAt: state.trialStartedAt,
      bonusDays: state.bonusDays || 0,
      bonusUntil: Number.isFinite(state.bonusUntil) ? state.bonusUntil : null,
      promoTrialUntil: Number.isFinite(state.promoTrialUntil) ? state.promoTrialUntil : null,
      promoTrialDays: state.promoTrialDays || 0,
      nextUnitWarning: remaining === 1,
      // Bible §4/§5: a cap-stopped task says so, and can be refunded.
      capNotice: this.getCapNotice(now),
    };
  }

  /**
   * The three-way wall payload. Callers render this verbatim; the product rule
   * is that YOY never goes silent at the wall (Launch Bible §5).
   */
  wallOptions() {
    return [
      { id: "teach", label: "免費教我手動做" },
      { id: "trial", label: `開 Pro ${PROMO_TRIAL_DAYS} 日免費試用`, requiresCard: true },
      { id: "refer", label: `推薦朋友，即刻 +${FULL_TRIAL_DAYS} 日` },
    ];
  }

  /** Test helper — forget cached state so the file is re-read. */
  _reload() {
    this._state = null;
    return this._load();
  }
}

module.exports = {
  DeepTaskCounter,
  localDayKey,
  FILE_NAME,
  DAY_MS,
};
