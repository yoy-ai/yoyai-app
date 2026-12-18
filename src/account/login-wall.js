"use strict";

/**
 * YOY — 14-DAY LOGIN WALL (Boss 2026-12-06, relayed by Charles 2026-12-07)
 * ==================================================================
 *
 * THE RULE
 * --------
 *   Early access is free and unlimited — no quota, no meter, no paywall.
 *   Once a user has genuinely USED YOY for 14 days, we ASK them to sign in.
 *   They keep using it for free afterwards; the ask is what lets us keep
 *   their basic info and usage for research and for proving the client base.
 *
 * WHAT "USED" MEANS — AND WHY IT IS NOT "OPENED"
 * ----------------------------------------------
 *   The clock starts on the user's FIRST DEEP TASK (YOY acting on their
 *   machine), never on opening the app. An app-open count would punish
 *   someone who only looks around — that is the opposite of "no resistance
 *   to start up".
 *
 * HARD INVARIANTS (same family as signup-funnel.js)
 * -------------------------------------------------
 *  1. NEVER A WALL. shouldBlock() returns false in every state, forever.
 *     Nothing in this module can stop a Deep Task, a chat, or a save.
 *  2. HQ AGENTS ARE EXEMPT. A relayed "do not ask" from HQ is not a user
 *     declining an offer — it is an operator, and operators are never asked.
 *  3. NEVER SILENT (§9.1). Every verdict carries a human sentence.
 *  4. FAIL-SOFT. No method throws. This rides ordinary product use.
 *
 * This module owns ONE number (GRACE_DAYS) and ONE timestamp. It reads no
 * pricing, no quota, no trial, and no entitlement state.
 */

const fs = require("fs");
const path = require("path");
const logger = require("../runtime/logger.js");
const { resolveAppDataDir } = require("./machine-identity.js");
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write.js");

/** How many days of real use before we ask for a sign-in. */
const GRACE_DAYS = 14;

const DAY_MS = 24 * 60 * 60 * 1000;
const STATE_VERSION = 1;
const FILE_NAME = "login-wall.json";

const MESSAGES = Object.freeze({
  ask: "你已經用咗 YOY 14 日喇。登入一個帳戶，你啲記憶同設定就會跟住你走 — 唔登入都照用得，唔會停。",
  signedIn: "你已經登入咗，記憶同設定會跟住你走。",
  hqExempt: "內部測試帳戶，唔需要登入。",
  noClock: "你而家嘅使用完全唔受影響。",
  later: "冇問題，你繼續用，功能唔會停。想登入嘅時候喺「帳戶」分頁就得。",
});

function _emptyState() {
  return {
    version: STATE_VERSION,
    firstDeepTaskAt: null,
  };
}

function _readState(file) {
  try {
    const raw = fs.readFileSync(file, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && parsed.version === STATE_VERSION) {
      return Object.assign(_emptyState(), parsed);
    }
  } catch (e) {
    logger.debug?.(`[LoginWall] State unreadable, starting fresh: ${e.message}`);
  }
  return _emptyState();
}

class LoginWall {
  /**
   * @param {{dir?: string, now?: () => number, gracedays?: number}} [opts]
   *   `dir` overrides the app-data dir (tests / portable builds).
   */
  constructor(opts = {}) {
    this._dir = opts.dir || null;
    this._now = typeof opts.now === "function" ? opts.now : () => Date.now();
    this._state = null;
    // Per-process latch: ask once per app session, never on every boot tick.
    this._askedThisSession = false;
  }

  _file() {
    return path.join(resolveAppDataDir(this._dir, "LoginWall"), FILE_NAME);
  }

  _load() {
    if (this._state) return this._state;
    this._state = _readState(this._file());
    return this._state;
  }

  _persist() {
    try {
      const file = this._file();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      writeJsonAtomicSync(file, this._state);
      return true;
    } catch (e) {
      logger.warn?.(`[LoginWall] Persist failed (${e.message}) — continuing in memory`);
      return false;
    }
  }

  /** Epoch ms of the first Deep Task on this machine, or null if none yet. */
  getFirstDeepTaskAt() {
    const at = this._load().firstDeepTaskAt;
    return Number.isFinite(at) ? at : null;
  }

  /**
   * Record that a Deep Task genuinely ran on this machine. Idempotent — the
   * first one wins, so re-running never restarts the clock.
   */
  noteDeepTask() {
    const s = this._load();
    if (Number.isFinite(s.firstDeepTaskAt)) return false;
    s.firstDeepTaskAt = this._now();
    this._persist();
    logger.info?.(`[LoginWall] Clock started at ${new Date(s.firstDeepTaskAt).toISOString()} (${GRACE_DAYS}d)`);
    return true;
  }

  /** The wall is an ask. Pinned to false — callers assert it, they never derive it. */
  shouldBlock() {
    return false;
  }

  /**
   * Should we ask this user to sign in right now?
   *
   * @param {{signedIn?: boolean, isHq?: boolean}} ctx
   * @returns {{ask: boolean, blocking: false, reason: string, daysLeft: number,
   *            copy: string}}
   */
  evaluate(ctx = {}) {
    const signedIn = ctx.signedIn === true;
    const isHq = ctx.isHq === true;
    const base = { blocking: false };

    if (signedIn) {
      return { ...base, ask: false, reason: "signed-in", daysLeft: 0, copy: MESSAGES.signedIn };
    }
    if (isHq) {
      return { ...base, ask: false, reason: "hq-exempt", daysLeft: 0, copy: MESSAGES.hqExempt };
    }

    const first = this.getFirstDeepTaskAt();
    const now = this._now();
    // No clock yet, or a clock from the future (system date moved backwards):
    // either way there is nothing honest to count, so we never ask.
    if (first === null || first > now) {
      return { ...base, ask: false, reason: "no-clock", daysLeft: GRACE_DAYS, copy: MESSAGES.noClock };
    }

    const elapsed = now - first;
    const daysLeft = Math.max(0, GRACE_DAYS - Math.floor(elapsed / DAY_MS));
    if (daysLeft > 0) {
      return { ...base, ask: false, reason: "in-grace", daysLeft, copy: MESSAGES.noClock };
    }

    if (this._askedThisSession) {
      return { ...base, ask: false, reason: "already-asked", daysLeft: 0, copy: MESSAGES.later };
    }
    this._askedThisSession = true;
    return { ...base, ask: true, reason: "grace-over", daysLeft: 0, copy: MESSAGES.ask };
  }

  /** The user said "later". Honoured for the rest of this session. */
  recordLater() {
    this._askedThisSession = true;
    return { ok: true, copy: MESSAGES.later };
  }
}

let _shared = null;

/** Process-wide instance (mirrors getSharedFunnel in signup-funnel.js). */
function getSharedLoginWall() {
  if (!_shared) _shared = new LoginWall();
  return _shared;
}

function _resetShared() {
  _shared = null;
}

module.exports = {
  LoginWall,
  getSharedLoginWall,
  _resetShared,
  GRACE_DAYS,
  FILE_NAME,
  STATE_VERSION,
  MESSAGES,
};
