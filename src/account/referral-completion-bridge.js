/**
 * YOY — REFERRAL COMPLETION BRIDGE  (W107, Launch Bible §6)
 *
 * THE DEFECT THIS FIXES
 * ---------------------
 * Bible §6: "Referral = two-sided 14 days each ... award fires ONLY when the
 * friend completes their FIRST deep task."
 *
 * Every piece of that sentence was built and green under test:
 *   - referral-manager.recordFriendCompletion()  decides whether to pay
 *   - referral-manager.claimWelcomeBonus()       pays the friend's side
 *   - referral-payout.settle()                   settles Free(+14d) / Pro($29)
 *   - referral-notifier.notifyAward()            tells the user, never silently
 *   - entitlement-gate.recordReferralCompletion() / .settleReferralAward()
 *
 * ...and NOTHING in production ever called the referrer-side ones. Grep found
 * zero non-test callers for `recordReferralCompletion` and `settleReferralAward`
 * on the gate. So the referee's welcome bonus fired (it is reachable from
 * checkTool), while the REFERRER earned nothing, forever, silently. The one
 * moment the Bible says the award fires was the one moment nobody listened for.
 *
 * WHAT THIS MODULE DOES — routing only, never pricing
 * ---------------------------------------------------
 *   FRIEND side   noteFirstDeepTask()    detect the friend's FIRST genuine
 *                                        completion, derive the referrer code
 *                                        they arrived with, queue the award row.
 *   REFERRER side applyIncomingAward()   a row naming MY code -> gate decides
 *                                        (cap / self / same-machine guards all
 *                                        stay in referral-manager) -> settle ->
 *                                        notify.
 *   DRAIN         drainOutbox()          retry queued rows; survives missing
 *                                        Supabase creds without throwing.
 *
 * RULES IT MUST NOT BREAK
 *   - NEVER SILENT (Bible §5). Every refusal carries a spoken `message`; a
 *     queued-but-not-yet-synced award says so out loud instead of vanishing.
 *   - NEVER BREAK A TASK. Every entry point is fail-soft and returns a record.
 *     A referral bug must never fail the deep task that triggered it.
 *   - FIRST deep task ONLY. Failed / capped / refunded / aborted tasks never
 *     qualify, and per-referrer reporting is one-shot and persisted.
 *   - NO PRICING MATHS HERE. Days come from entitlements.REFERRAL_BONUS_DAYS,
 *     the cap from entitlements.REFERRAL_YEARLY_CAP. This file routes.
 *   - MISSING CREDS = QUEUE + TODO, never an error (the convention already used
 *     by pricing-store.js and referral-notifier.js).
 *
 * All user-facing copy is Traditional Chinese (Cantonese), matching the wall
 * (W90/W91) and the nudge. Logs and comments stay English like the rest of src/.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const logger = require("../runtime/logger.js");
// batch151: shared atomic-write util (unique scratch + bounded EPERM/EACCES/EBUSY rename retry) - was fixed .tmp + single un-retried renameSync
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write.js");
const { REFERRAL_BONUS_DAYS, REFERRAL_YEARLY_CAP } = require("./entitlements.js");
const { normaliseCode } = require("./referral-manager.js");

const STATE_VERSION = 1;
const FILE_NAME = "referral-completion-bridge.json";

/**
 * Silent-catch census (W1110-A38): all four intentional swallows in this module
 * now route through this ONE bounded trail owner instead of four hand-copied
 * empty catch blocks. Expected degraded paths stay SILENT by contract, so this
 * adds no log spam and no behaviour change: Electron absent under tests/CLI, an
 * absent ledger / absent legacy tmp, and a gate with no machine id are all
 * normal. Only an UNEXPECTED code traces, and the trace is bounded so a hostile
 * error message can never flood the log.
 */
const SWALLOW_TRACE_MAX = 200;
const EXPECTED_SILENT_CODES = Object.freeze(["ENOENT", "MODULE_NOT_FOUND", "EACCES", "ENOTDIR"]);

function _noteSwallowed(site, err) {
  const code = err && err.code ? String(err.code) : "";
  if (EXPECTED_SILENT_CODES.includes(code)) return;
  const detail = (err && err.message) || String(err || "unknown");
  logger.warn(`[ReferralBridge] ${site}: ${String(detail).slice(0, SWALLOW_TRACE_MAX)}`);
}

/** Bounded queue — a sync backlog must never grow without limit. */
const MAX_OUTBOX = 100;

/**
 * Outcomes that must NEVER unlock a referral award. Bible §6 says the award
 * fires when the friend *completes* a deep task; a task that failed, was
 * refunded, or was stopped by the 20-minute cap did not complete.
 */
const NON_QUALIFYING_OUTCOMES = Object.freeze([
  "failed",
  "error",
  "errored",
  "refunded",
  "refund",
  "capped",
  "cap",
  "timeout",
  "timed_out",
  "cancelled",
  "canceled",
  "aborted",
  "denied",
  "skipped",
]);

/** Credential hint shown when the cloud ledger cannot be reached yet. */
const STORE_KEY_ENV = "YOY_SUPABASE_SERVICE_KEY";

/**
 * Every reason this module can return, in plain Cantonese. Bible §5 forbids a
 * silent refusal, so `messageFor()` has no "unknown" hole — it always speaks.
 */
const REASON_COPY = Object.freeze({
  not_a_completion: "呢個任務未完成，推薦獎賞要等朋友真正完成第一個 Deep Task 先會發。",
  did_not_run: "呢次冇真正喺機器上執行，所以未計入推薦獎賞。",
  not_referred: "你未用推薦碼加入，所以暫時冇推薦獎賞。",
  referral_unavailable: "推薦系統暫時未載入到，獎賞記錄冇丟失，稍後會重試。",
  already_reported: "你朋友嘅推薦獎賞已經喺佢第一個 Deep Task 完成時發放，唔會重複。",
  already_awarded: "呢個推薦已經發放過，唔會重複計算。",
  not_mine: "呢筆獎賞唔屬於你嘅推薦碼，已忽略。",
  invalid_referrer_code: "推薦碼格式唔正確，獎賞未發放。",
  invalid_friend_code: "朋友嘅推薦碼未齊全，獎賞暫時未能發放。",
  self_referral: "唔可以用自己嘅推薦碼，獎賞未發放。",
  same_machine: "同一個機器唔可以互相推薦，獎賞未發放。",
  same_ip: "同一 IP 今日推薦次數已滿，聽日再試。",
  yearly_cap: `今年嘅推薦上限（${REFERRAL_YEARLY_CAP} 個）已經用滿，明年會自動重置。`,
  cap_remaining: "已經到達今年推薦上限。",
  cloud_pending_creds: "獎賞已經安全記錄喺本機，等雲端金鑰設定好就會自動同步。",
  store_unavailable: "雲端賬本暫時未接上，獎賞已排隊等同步。",
  no_award_path: "推薦獎賞暫時無路徑可用，已記錄待修復。",
});

const TODO_CREDS = `TODO(creds): set ${STORE_KEY_ENV} (Supabase service-role key) — awards stay queued locally until then`;

/**
 * Never-silent copy. Always returns a string.
 * @param {string} reason
 * @returns {string}
 */
function messageFor(reason) {
  const key = String(reason || "");
  if (REASON_COPY[key]) return REASON_COPY[key];
  return `推薦獎賞暫時未能發放（${key || "未知原因"}），詳情已寫入本機記錄。`;
}

function _resolveDir(explicitDir) {
  if (explicitDir) return explicitDir;
  try {
    const { app } = require("electron");
    if (app && typeof app.getPath === "function") return app.getPath("userData");
  } catch (e) {
    /* expected — not running under Electron (tests, CLI); platform fallback dirs below */
    _noteSwallowed("_resolveDir:electron-app-path", e);
  }
  const home = os.homedir() || ".";
  if (process.platform === "win32") {
    return path.join(process.env.APPDATA || path.join(home, "AppData", "Roaming"), "YOY");
  }
  if (process.platform === "darwin") {
    return path.join(home, "Library", "Application Support", "YOY");
  }
  return path.join(home, ".config", "YOY");
}

function _emptyState() {
  return {
    version: STATE_VERSION,
    // referrerCode -> { at } — the friend's one-shot report guard
    reported: {},
    // referrerCode:friendCode -> { at } — the referrer's applied guard
    applied: {},
    // rows waiting for the cloud ledger
    outbox: [],
  };
}

/**
 * Routes a friend's first deep task into a two-sided referral award, and applies
 * awards that name this machine's own referral code.
 */
class ReferralCompletionBridge {
  /**
   * @param {object} [opts]
   * @param {string}  [opts.dir]      ledger directory (tests)
   * @param {object}  [opts.gate]     entitlement-gate instance (preferred)
   * @param {object}  [opts.referral] explicit referral manager (tests)
   * @param {object}  [opts.store]    pricing-store (tests / reuse)
   * @param {object}  [opts.notifier] explicit notifier (tests)
   * @param {string}  [opts.machineId]
   * @param {() => number} [opts.clock]
   */
  constructor(opts = {}) {
    this._dir = opts.dir || null;
    this._gate = opts.gate || null;
    this._referralOverride = opts.referral || null;
    this._store = opts.store || null;
    this._notifierOverride = opts.notifier || null;
    this._machineId = opts.machineId || null;
    this._clock = typeof opts.clock === "function" ? opts.clock : Date.now;
    this._state = null;
  }

  // ------------------------------------------------------------- persistence

  get storePath() {
    return path.join(_resolveDir(this._dir), FILE_NAME);
  }

  _load() {
    if (this._state) return this._state;
    try {
      const raw = fs.readFileSync(this.storePath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && parsed.version === STATE_VERSION) {
        if (!parsed.reported || typeof parsed.reported !== "object") parsed.reported = {};
        if (!parsed.applied || typeof parsed.applied !== "object") parsed.applied = {};
        if (!Array.isArray(parsed.outbox)) parsed.outbox = [];
        this._state = parsed;
        return this._state;
      }
    } catch (e) {
      /* expected — first run / corrupt ledger -> fresh state, non-fatal, never a crash */
      _noteSwallowed("_load:read-ledger", e);
    }
    this._state = _emptyState();
    return this._state;
  }

  _save() {
    const state = this._load();
    try {
      fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
      // batch151: writeJsonAtomicSync - unique scratch (concurrent _save can no longer steal each others tmp)
      // + bounded EPERM/EACCES/EBUSY rename retry (AV/indexer hiccup no longer silently drops a ledger save).
      writeJsonAtomicSync(this.storePath, state, 2);
      // sweep legacy fixed-tmp stranded by the pre-batch151 pattern (best-effort, absent = fine)
      try { fs.unlinkSync(`${this.storePath}.tmp`); } catch (e) {
        /* cleanup — best-effort legacy fixed-tmp sweep; absent = fine, safe to ignore */
        _noteSwallowed("_save:legacy-tmp-sweep", e);
      }
    } catch (e) {
      logger.warn?.(`[ReferralBridge] could not persist ledger: ${e.message}`);
    }
  }

  /** Test helper — forget cached state so the file is re-read. */
  _reload() {
    this._state = null;
    return this._load();
  }

  // ---------------------------------------------------------------- plumbing

  /**
   * Single owner for gate-collaborator resolution (dedup x3): explicit
   * override wins, gate getter probed once, gate failure = debug line.
   */
  _viaGate(gateGetter, override, label) {
    if (override) return override;
    try {
      if (this._gate && typeof this._gate[gateGetter] === "function") {
        return this._gate[gateGetter]();
      }
    } catch (e) {
      logger.debug?.(`[ReferralBridge] ${label} unavailable: ${e.message}`);
    }
    return null;
  }

  /** The referral manager, via the gate when available. */
  _referral() {
    return this._viaGate("_getReferral", this._referralOverride, "referral");
  }

  _notifier() {
    return this._viaGate("_getNotifier", this._notifierOverride, "notifier");
  }

  _pricingStore() {
    return this._viaGate("_getPricingStore", this._store, "pricing store");
  }

  _machineIdSafe() {
    if (this._machineId) return this._machineId;
    try {
      if (this._gate && typeof this._gate._machineIdSafe === "function") {
        return this._gate._machineIdSafe();
      }
    } catch (e) {
      /* expected — gate machine-id unavailable; fall through to cached/null, safe to ignore */
      _noteSwallowed("_machineIdSafe:gate-delegation", e);
    }
    return null;
  }

  _ownCode() {
    const referral = this._referral();
    if (!referral || typeof referral.getCode !== "function") return null;
    try {
      return normaliseCode(referral.getCode());
    } catch (e) {
      // expected — own-code probe fails on gate fallback paths; still never throws
      logger.debug?.(`[ReferralBridge] own code unavailable: ${e.message}`);
      return null;
    }
  }

  /** A refusal that still speaks (Bible §5). Never throws. */
  _refuse(reason, extra = {}) {
    return {
      ok: false,
      awarded: false,
      queued: false,
      reason,
      message: messageFor(reason),
      ...extra,
    };
  }

  // ------------------------------------------------------------- FRIEND side

  /**
   * A deep task just reached a terminal state on the FRIEND's machine.
   *
   * Queues the award for the referrer exactly once per referrer code, and only
   * when the outcome is a genuine completion. Synchronous and fail-soft: call it
   * from the task path without a try/catch.
   *
   * @param {object} [input]
   * @param {string} [input.outcome] "completed" (default) | failed | refunded | capped | ...
   * @param {boolean} [input.ran]    false when nothing actually executed
   * @param {string} [input.friendMachineId]
   * @param {string} [input.ipHash]
   * @param {number} [input.now]
   * @returns {object} record with `ok`, `queued`, `reason`, `message`
   */
  noteFirstDeepTask(input = {}) {
    const now = Number.isFinite(input.now) ? input.now : this._clock();
    try {
      const outcome = String(input.outcome || "completed").toLowerCase();
      if (NON_QUALIFYING_OUTCOMES.indexOf(outcome) !== -1) {
        return this._refuse("not_a_completion", { outcome });
      }
      if (input.ran === false) return this._refuse("did_not_run", { outcome });

      const referral = this._referral();
      if (!referral) return this._refuse("referral_unavailable");

      const referrerCode = normaliseCode(
        typeof referral.getReferredBy === "function" ? referral.getReferredBy() : null,
      );
      if (!referrerCode) return this._refuse("not_referred");

      const state = this._load();
      if (state.reported[referrerCode]) {
        return this._refuse("already_reported", {
          referrerCode,
          firstReportedAt: state.reported[referrerCode].at || null,
        });
      }

      // Mark BEFORE queuing: a crash between the two must never double-report
      // an award the referrer has already been paid for.
      state.reported[referrerCode] = { at: new Date(now).toISOString() };

      const row = {
        referrerCode,
        referredMachineId: input.friendMachineId || this._machineIdSafe(),
        days: REFERRAL_BONUS_DAYS,
        awardedAt: now,
        firstDeepTaskAt: now,
      };
      const friendCode = this._ownCode();
      if (friendCode) row.friendCode = friendCode;
      if (input.ipHash) row.ipHash = input.ipHash;

      state.outbox.push({
        row,
        queuedAt: new Date(now).toISOString(),
        attempts: 0,
        lastReason: null,
      });
      if (state.outbox.length > MAX_OUTBOX) {
        state.outbox = state.outbox.slice(-MAX_OUTBOX);
      }
      this._save();

      logger.info?.(`[ReferralBridge] first deep task queued for referrer ${referrerCode}`);
      return {
        ok: true,
        awarded: false, // the referrer is paid on their own machine
        queued: true,
        referrerCode,
        friendCode: friendCode || null,
        days: REFERRAL_BONUS_DAYS,
        row,
        message: messageFor("cloud_pending_creds"),
      };
    } catch (e) {
      logger.warn?.(`[ReferralBridge] noteFirstDeepTask failed: ${e.message}`);
      return this._refuse(e.message || "note_failed");
    }
  }

  /**
   * Convenience: record the first deep task, then try the cloud ledger once.
   * Awaitable, still never throws.
   */
  async reportFirstDeepTask(input = {}) {
    const noted = this.noteFirstDeepTask(input);
    if (!noted.queued) return noted;
    const drain = await this.drainOutbox({ now: input.now });
    return { ...noted, drain, pushed: drain.drained > 0 };
  }

  // ------------------------------------------------------------------- drain

  /**
   * Push queued award rows into the server ledger (`pricing-store.pushAward`,
   * whose upsert on referred_machine_id makes a replay idempotent).
   *
   * A missing service key is NOT an error — the rows stay queued and the result
   * carries the TODO, exactly like pricing-store / referral-notifier.
   *
   * @param {{now?:number}} [opts]
   * @returns {Promise<object>} never rejects
   */
  async drainOutbox(opts = {}) {
    const state = this._load();
    const pending = state.outbox.length;
    if (pending === 0) {
      return { ok: true, drained: 0, remaining: 0, skipped: true, reason: "empty" };
    }

    const store = this._pricingStore();
    if (!store || typeof store.pushAward !== "function") {
      return {
        ok: false,
        drained: 0,
        remaining: pending,
        reason: "store_unavailable",
        message: messageFor("store_unavailable"),
        todo: TODO_CREDS,
      };
    }
    if (typeof store.isEnabled === "function" && !store.isEnabled()) {
      return {
        ok: false,
        drained: 0,
        remaining: pending,
        reason: "cloud_pending_creds",
        message: messageFor("cloud_pending_creds"),
        todo: TODO_CREDS,
      };
    }

    let drained = 0;
    const kept = [];
    const failures = [];

    for (const item of state.outbox) {
      try {
        const res = await store.pushAward(item.row);
        if (res?.ok) {
          drained += 1;
          continue;
        }
        item.attempts = (Number(item.attempts) || 0) + 1;
        item.lastReason = (res && (res.reason || (res.skipped ? "skipped" : null))) || "unknown";
        kept.push(item);
        failures.push(item.lastReason);
      } catch (e) {
        item.attempts = (Number(item.attempts) || 0) + 1;
        item.lastReason = e.message || "push_failed";
        kept.push(item);
        failures.push(item.lastReason);
      }
    }

    state.outbox = kept.slice(-MAX_OUTBOX);
    this._save();

    return {
      ok: failures.length === 0,
      drained,
      remaining: state.outbox.length,
      failures,
      message: failures.length === 0 ? null : messageFor(failures[0]),
      todo: failures.length === 0 ? null : TODO_CREDS,
    };
  }

  // ----------------------------------------------------------- REFERRER side

  /**
   * Apply an award row that names MY referral code.
   *
   * The gate owns every guard (yearly cap 6, self-referral, same machine, same
   * IP) — this method only routes and then makes sure the outcome is spoken.
   *
   * @param {object} row   cloud row (`referrer_code`, `referred_machine_id`, ...)
   *                         or the local shape ({ referrerCode, friendCode })
   * @param {object} [opts] passed through to settle (`plan`, `customerId`, ...)
   * @returns {Promise<object>} never rejects
   */
  async applyIncomingAward(row = {}, opts = {}) {
    const now = Number.isFinite(opts.now) ? opts.now : this._clock();
    try {
      const referral = this._referral();
      if (!referral) return this._refuse("referral_unavailable");

      const myCode = this._ownCode();
      const referrerCode = normaliseCode(row.referrerCode || row.referrer_code);
      if (!referrerCode) return this._refuse("invalid_referrer_code");
      if (!myCode || referrerCode !== myCode) {
        return this._refuse("not_mine", { referrerCode, myCode: myCode || null });
      }

      const friendCode = normaliseCode(row.friendCode || row.friend_code || row.referredCode);
      const friendMachineId = row.referredMachineId || row.referred_machine_id || row.friendMachineId || null;
      const ip = row.ip || row.ipHash || row.ip_hash || null;

      const appliedKey = `${referrerCode}:${friendCode || friendMachineId || "unknown"}`;
      const state = this._load();
      if (state.applied[appliedKey]) {
        return this._refuse("already_awarded", {
          referrerCode,
          appliedAt: state.applied[appliedKey].at || null,
        });
      }

      // The gate decides. It holds the cap, self-referral, same-machine and
      // same-IP guards; nothing is re-implemented here.
      let completion = null;
      try {
        if (this._gate && typeof this._gate.recordReferralCompletion === "function") {
          completion = this._gate.recordReferralCompletion({
            friendCode,
            friendMachineId,
            ip,
            now,
          });
        } else if (typeof referral.recordFriendCompletion === "function") {
          completion = referral.recordFriendCompletion({
            friendCode,
            friendMachineId,
            ip,
            now,
            selfMachineId: this._machineIdSafe(),
          });
        } else {
          return this._refuse("no_award_path");
        }
      } catch (e) {
        logger.warn?.(`[ReferralBridge] recordReferralCompletion failed: ${e.message}`);
        return this._refuse(e.message || "record_failed");
      }

      if (!completion || completion.awarded !== true) {
        const reason = completion?.reason || "not_awarded";
        return this._refuse(reason, { referrerCode, completion });
      }

      // Settle in the right currency of reward: Free -> +14 days,
      // Pro -> $29 one-off credit. Days were already paid by the gate's payout
      // binder, so settle() must not pay them twice.
      let settlement = null;
      try {
        if (this._gate && typeof this._gate.settleReferralAward === "function") {
          settlement = await this._gate.settleReferralAward(completion, {
            ...opts,
            now,
            friendCode,
            customerId: opts.customerId || row.referredUserId || row.referred_user_id || null,
          });
        }
      } catch (e) {
        logger.warn?.(`[ReferralBridge] settleReferralAward failed: ${e.message}`);
      }

      // NEVER SILENT (Bible §5): the in-app record is written before any network
      // channel is attempted, and a dead transport can never swallow the reward.
      let notification = null;
      try {
        const notifier = this._notifier();
        if (notifier && typeof notifier.notifyAward === "function") {
          notification = await notifier.notifyAward(completion, settlement || {}, {
            plan: settlement?.plan || opts.plan,
            now,
          });
        }
      } catch (e) {
        logger.warn?.(`[ReferralBridge] notifyAward failed: ${e.message}`);
      }

      state.applied[appliedKey] = { at: new Date(now).toISOString() };
      this._save();

      const days = Number.isFinite(completion.days) ? completion.days : REFERRAL_BONUS_DAYS;
      logger.info?.(`[ReferralBridge] award applied for ${referrerCode} (+${days}d)`);

      return {
        ok: true,
        awarded: true,
        queued: false,
        reason: "awarded",
        referrerCode,
        friendCode: friendCode || null,
        days,
        settlement,
        notification,
        message: `推薦成功！你同朋友各得 ${days} 日。`,
      };
    } catch (e) {
      logger.warn?.(`[ReferralBridge] applyIncomingAward failed: ${e.message}`);
      return this._refuse(e.message || "apply_failed");
    }
  }

  // ------------------------------------------------------------------ status

  /** Ops / account-screen view. Read-only, never throws. */
  getStatus() {
    const state = this._load();
    let storeEnabled = false;
    try {
      const store = this._pricingStore();
      storeEnabled = Boolean(store && typeof store.isEnabled === "function" && store.isEnabled());
    } catch (_e) {
      /* optional pricing-store probe — non-fatal; contract is read-only never-throw, cloudEnabled=false is the correct degraded answer */
      storeEnabled = false;
    }
    return {
      reported: Object.keys(state.reported).length,
      applied: Object.keys(state.applied).length,
      queued: state.outbox.length,
      cloudEnabled: storeEnabled,
      yearlyCap: REFERRAL_YEARLY_CAP,
      bonusDays: REFERRAL_BONUS_DAYS,
      todo: storeEnabled ? null : TODO_CREDS,
      storePath: this.storePath,
    };
  }
}

module.exports = {
  ReferralCompletionBridge,
  messageFor,
  NON_QUALIFYING_OUTCOMES,
  REASON_COPY,
  TODO_CREDS,
  MAX_OUTBOX,
  FILE_NAME,
  STATE_VERSION,

};
