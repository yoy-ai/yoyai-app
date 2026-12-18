/**
 * YOY — Referral INTAKE (Launch Bible v1.0 §6 + Workstream 7).
 *
 * THE HOLE THIS FILLS
 * ------------------
 * W86/W92/W93 built the *outbound* half of the referral loop: we can generate
 * a code, show a share link, decide the award, and notify the referrer. But
 * the very first step of the flow was missing:
 *
 *   "A taps Refer → gets yoy.ai/r/A7X9 → B taps link (code auto-carried,
 *    zero typing) → B signs up with Google 1-click → referred_by = A7X9"
 *
 * Nothing in the app could RECEIVE a code. `ReferralManager.attributeIncoming`
 * existed but had no caller — so a friend who clicked a real share link landed
 * on a normal launch and silently got nothing. The loop was open at exactly
 * the point that determines whether referrals ever pay out.
 *
 * WHAT THIS MODULE DOES (and deliberately does NOT do)
 * ---------------------------------------------------
 *  1. PARSE  — pull a code out of whatever the OS handed us: a deep link
 *              (`yoy.ai/r/A7X9`), a cold-start argv, a `second-instance`
 *              command line, a pasted string, or a bare code.
 *  2. STAGE  — write it to disk BEFORE any identity exists. This is the whole
 *              trick behind "lazy registration" (Bible §9.2: "Registration is
 *              an offer, not a wall — anonymous first"): the friend may click
 *              the link, close the app, and come back three days later. The
 *              code has to survive that, or first-touch attribution is lost.
 *  3. APPLY  — hand the staged code to the live EntitlementGate, which is the
 *              ONLY authority on attribution. Binding is permanent and
 *              single-level, so we never overwrite an existing one.
 *
 * NEVER: pricing, awarding, day-counting, plan logic, fraud adjudication.
 * Those live in referral-manager / referral-payout / entitlement-gate. This
 * layer only moves a short string from the operating system into the gate.
 *
 * NEVER SILENT (§9.1): every exit path returns human copy. A rejected code
 * still says why, in the user's words, instead of vanishing.
 *
 * FAIL-SOFT: no method throws. Intake runs during app boot and inside the
 * argv handler — an exception there would break launch, and a broken launch is
 * infinitely worse than a lost referral.
 */

const fs = require("fs");
const path = require("path");
const logger = require("../runtime/logger.js");
const { resolveAppDataDir } = require("./machine-identity.js");
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write.js");

// Single source of truth for code shape — never re-implement the alphabet.
const { normaliseCode } = require("./referral-manager.js");

const STATE_VERSION = 1;
const FILE_NAME = "referral-intake.json";

/** Hosts we treat as ours when parsing a link. */
const LINK_HOSTS = ["yoy.ai", "www.yoy.ai", "yoyai.io", "www.yoyai.io"];
/** Path prefix that carries a code. */
const LINK_PATH = "/r/";

/**
 * Anti-stale guard, NOT a pricing rule. A code clicked today and applied two
 * years later would attribute a user to a stranger who may not even be a
 * customer any more. 90 days keeps "clicked, got busy, came back" working
 * while dropping genuinely dead first-touch data.
 */
const DEFAULT_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

/** A hostile argv/URL must never be able to make us buffer megabytes. */
const MAX_INPUT_LEN = 2048;

/** Reasons that mean "stop trying" — the staged code will never bind. */
const TERMINAL_REASONS = new Set([
  "invalid_code",
  "self_referral",
  "already_referred",
  "already_attributed",
  "expired",
]);

const MESSAGES = {
  applied: (code) => `推薦碼 ${code} 已套用 — 你同朋友各多 14 日全功能。`,
  already_attributed: (code) => `推薦碼 ${code} 已經套用過喇。`,
  staged: (code) => `推薦碼 ${code} 已記低，開通帳戶之後會自動套用。`,
  already_referred: () => "你已經綁定咗一個推薦碼，推薦獎賞每部機只計一次。",
  self_referral: () => "唔可以用自己嘅推薦碼。",
  invalid_code: () => "搵唔到有效嘅推薦碼，你可以喺「推薦」頁手動輸入。",
  expired: () => "呢個推薦碼放得太耐，已經過期冇套用。",
  unavailable: (code) => `推薦碼 ${code} 已記低，稍後會自動套用。`,
  none: () => "",
};

function messageFor(reason, code) {
  const fn = MESSAGES[reason];
  return typeof fn === "function" ? fn(code) : MESSAGES.invalid_code();
}


function _emptyState() {
  return {
    version: STATE_VERSION,
    code: null, // staged, not yet bound
    stagedAt: null,
    source: null, // argv | url | paste | manual
    attempts: 0,
    lastReason: null,
  };
}

/**
 * Strip a raw string down to a candidate code.
 * Accepts `ABC123`, ` abc-123 `, full links (with query/hash), and links
 * wrapped in argv noise.
 */
function _codeFromString(input) {
  if (typeof input !== "string") return null;
  let raw = input.trim();
  if (!raw) return null;
  if (raw.length > MAX_INPUT_LEN) raw = raw.slice(0, MAX_INPUT_LEN);

  // Tolerate quoting the shell may have left behind.
  raw = raw.replace(/^["'<]+|["'>]+$/g, "");

  const lower = raw.toLowerCase();
  const looksLikeLink = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) || lower.includes("yoy");

  if (looksLikeLink) {
    const idx = lower.lastIndexOf(LINK_PATH);
    if (idx < 0) return null;
    let tail = raw.slice(idx + LINK_PATH.length);
    // Drop query/hash/anything trailing.
    tail = tail.split(/[?#\s]/)[0];
    return normaliseCode(tail);
  }

  // Bare code or "ABC-123" style paste.
  return normaliseCode(raw);
}

/**
 * Extract the first valid referral code from any inbound shape.
 * Arrays (argv) and objects ({url}) are walked; anything else is ignored.
 *
 * @param {string|string[]|{url?:string, code?:string}|null} input
 * @returns {string|null} normalised 6-char code, or null
 */
function extractCode(input) {
  try {
    if (!input) return null;
    if (Array.isArray(input)) {
      for (const item of input) {
        const found = extractCode(item);
        if (found) return found;
      }
      return null;
    }
    if (typeof input === "object") {
      return extractCode(input.url) || extractCode(input.code) || null;
    }
    return _codeFromString(input);
  } catch (e) {
    logger.debug?.(`[ReferralIntake] extract failed: ${e.message}`);
    return null;
  }
}

/**
 * True when the string is one of our share links. Used to avoid treating
 * arbitrary argv flags as referrals.
 */
function isReferralLink(input) {
  if (typeof input !== "string") return false;
  const lower = input.toLowerCase();
  if (!lower.includes(LINK_PATH)) return false;
  return LINK_HOSTS.some((host) => lower.includes(host));
}

/**
 * Find a referral code inside an Electron argv list.
 * macOS delivers `open-url` as argv on cold start; Windows/Linux deliver it
 * on the `second-instance` command line. Both reduce to "scan the arguments".
 *
 * @param {string[]} argv
 * @returns {string|null}
 */
function extractFromArgv(argv) {
  try {
    if (!Array.isArray(argv)) return null;
    for (const arg of argv) {
      if (typeof arg !== "string") continue;
      if (!isReferralLink(arg) && !isReferralLink(arg.replace(/^--url=/, ""))) continue;
      const code = extractCode(arg.replace(/^--url=/, ""));
      if (code) return code;
    }
    return null;
  } catch (e) {
    logger.debug?.(`[ReferralIntake] argv scan failed: ${e.message}`);
    return null;
  }
}

class ReferralIntake {
  /**
   * @param {object} [opts]
   * @param {string} [opts.dir]        state directory (tests)
   * @param {string} [opts.storePath]  exact file (tests)
   * @param {() => number} [opts.clock]
   * @param {number} [opts.maxAgeMs]   staged-code lifetime
   */
  constructor(opts = {}) {
    this.storePath = opts.storePath || path.join(resolveAppDataDir(opts.dir, "ReferralIntake"), FILE_NAME);
    this._clock = typeof opts.clock === "function" ? opts.clock : Date.now;
    this.maxAgeMs = Number.isFinite(opts.maxAgeMs) ? opts.maxAgeMs : DEFAULT_MAX_AGE_MS;
    this._state = null;
  }

  // ---------------------------------------------------------------- state io

  _load() {
    if (this._state) return this._state;
    let parsed = null;
    try {
      parsed = JSON.parse(fs.readFileSync(this.storePath, "utf8"));
    } catch (e) {
      logger.debug?.(`[ReferralIntake] state unreadable, starting clean: ${e.message}`);
      parsed = null;
    }
    if (!parsed || parsed.version !== STATE_VERSION) {
      this._state = _emptyState();
      return this._state;
    }
    this._state = { ..._emptyState(), ...parsed, version: STATE_VERSION };
    return this._state;
  }

  _save() {
    try {
      const dir = path.dirname(this.storePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      // AME v3 2026-10-28: atomic temp-file + rename write. An interrupted write
      // must never truncate the live store, because _load() swallows the parse
      // error and the next _save() would then overwrite it with an empty state,
      // silently losing every pending referral code.
      writeJsonAtomicSync(this.storePath, this._load()); // batch148: first-touch attribution must survive one rename hiccup
      return true;
    } catch (e) {
      // A failed write must never break launch — the code is simply retried
      // next time the link is opened.
      logger.warn?.(`[ReferralIntake] could not persist: ${e.message}`);
      return false;
    }
  }

  // -------------------------------------------------------------- public API

  /**
   * Persist a code we received but cannot attribute yet (no identity, or the
   * gate is not up because the app is still booting).
   *
   * @param {string} rawCode
   * @param {{source?:string, now?:number}} [opts]
   * @returns {{staged:boolean, code:string|null, reason?:string}}
   */
  stage(rawCode, opts = {}) {
    try {
      const code = extractCode(rawCode);
      if (!code) return { staged: false, code: null, reason: "invalid_code" };

      const now = Number.isFinite(opts.now) ? opts.now : this._clock();
      const state = this._load();

      // First touch wins — a second link never replaces a staged code.
      if (state.code && state.code !== code) {
        logger.info?.(`[ReferralIntake] keeping first-touch ${state.code}, ignoring ${code}`);
        return { staged: false, code: state.code, reason: "already_staged" };
      }
      if (state.code === code) {
        return { staged: true, code, reason: "already_staged" };
      }

      state.code = code;
      state.stagedAt = new Date(now).toISOString();
      state.source = typeof opts.source === "string" ? opts.source : "unknown";
      state.lastReason = null;
      this._save();
      logger.info?.(`[ReferralIntake] staged ${code} from ${state.source}`);
      return { staged: true, code };
    } catch (e) {
      logger.warn?.(`[ReferralIntake] stage failed: ${e.message}`);
      return { staged: false, code: null, reason: "error" };
    }
  }

  /** The staged code, if any (never consumes it). */
  peek(opts = {}) {
    try {
      const state = this._load();
      if (!state.code) return null;
      const now = Number.isFinite(opts.now) ? opts.now : this._clock();
      const stagedAt = Date.parse(state.stagedAt || "");
      const ageMs = Number.isFinite(stagedAt) ? Math.max(0, now - stagedAt) : null;
      return {
        code: state.code,
        stagedAt: state.stagedAt,
        source: state.source,
        ageMs,
        expired: this._isExpired(state, now),
      };
    } catch (e) {
      logger.debug?.(`[ReferralIntake] peek failed: ${e.message}`);
      return null;
    }
  }

  /** Drop the staged code (after a successful bind, or a terminal rejection). */
  clear(reason = null) {
    try {
      const state = this._load();
      state.code = null;
      state.stagedAt = null;
      state.source = null;
      state.lastReason = reason;
      this._save();
      return { cleared: true };
    } catch (e) {
      logger.warn?.(`[ReferralIntake] clear failed: ${e.message}`);
      return { cleared: false };
    }
  }

  _isExpired(state, now) {
    if (!Number.isFinite(this.maxAgeMs) || this.maxAgeMs <= 0) return false;
    const stagedAt = Date.parse(state.stagedAt || "");
    if (!Number.isFinite(stagedAt)) return false;
    return now - stagedAt > this.maxAgeMs;
  }

  /**
   * Hand the staged code to the gate — the sole attribution authority.
   *
   * Outcomes:
   *   bound        -> cleared, applied:true
   *   rejected     -> cleared (terminal reasons only), applied:false
   *   unavailable  -> KEPT for a later launch (lazy registration)
   *
   * @param {object|(() => object|null)} gate live EntitlementGate or provider
   * @param {{now?:number}} [opts]
   */
  applyTo(gate, opts = {}) {
    try {
      const state = this._load();
      if (!state.code) {
        return { applied: false, code: null, reason: "nothing_staged", message: MESSAGES.none(), settled: true };
      }

      const now = Number.isFinite(opts.now) ? opts.now : this._clock();
      const code = state.code;

      if (this._isExpired(state, now)) {
        this.clear("expired");
        return { applied: false, code, reason: "expired", message: MESSAGES.expired(), settled: true };
      }

      const live = typeof gate === "function" ? gate() : gate;
      if (!live || typeof live.attributeReferral !== "function") {
        // App booting / gate not wired yet. Hold the code, say so, retry later.
        return {
          applied: false,
          code,
          reason: "unavailable",
          message: MESSAGES.unavailable(code),
          settled: false,
        };
      }

      const result = live.attributeReferral(code, { now }) || {};
      state.attempts = (state.attempts || 0) + 1;

      if (result.ok) {
        this.clear("applied");
        return { applied: true, code, reason: "applied", message: MESSAGES.applied(code), settled: true };
      }

      const reason = result.reason || "invalid_code";
      if (TERMINAL_REASONS.has(reason)) {
        this.clear(reason);
        return {
          applied: false,
          code,
          reason,
          message: messageFor(reason, code),
          settled: true,
        };
      }

      // Unknown / transient — keep it and try again.
      state.lastReason = reason;
      this._save();
      return {
        applied: false,
        code,
        reason,
        message: MESSAGES.unavailable(code),
        settled: false,
      };
    } catch (e) {
      logger.warn?.(`[ReferralIntake] apply failed: ${e.message}`);
      return { applied: false, code: null, reason: "error", message: MESSAGES.unavailable(null), settled: false };
    }
  }

  /**
   * One-shot entry point used by every inbound surface.
   *
   * @param {string|string[]|{url?:string,code?:string}} input
   * @param {{gate?:object|Function, source?:string, now?:number}} [opts]
   */
  capture(input, opts = {}) {
    try {
      const source = opts.source || (Array.isArray(input) ? "argv" : "unknown");
      const staged = this.stage(input, { source, now: opts.now });
      if (!staged.staged && staged.reason === "invalid_code") {
        return {
          ok: false,
          code: null,
          applied: false,
          reason: "invalid_code",
          message: MESSAGES.invalid_code(),
        };
      }

      const gate = opts.gate !== undefined ? opts.gate : null;
      const applied = this.applyTo(gate, { now: opts.now });
      return {
        ok: true,
        code: applied.code || staged.code,
        applied: applied.applied,
        reason: applied.reason,
        settled: applied.settled,
        message: applied.message,
      };
    } catch (e) {
      logger.warn?.(`[ReferralIntake] capture failed: ${e.message}`);
      return { ok: false, code: null, applied: false, reason: "error", message: MESSAGES.invalid_code() };
    }
  }

  /**
   * Scan an Electron argv list (cold start or second-instance) and capture.
   * Returns `{ok:false, reason:"no_code"}` when this launch carried no link —
   * the caller should stay quiet in that case.
   */
  captureFromArgv(argv, opts = {}) {
    try {
      const code = extractFromArgv(argv);
      if (!code) {
        return { ok: false, code: null, applied: false, reason: "no_code", message: MESSAGES.none() };
      }
      return this.capture(code, { ...opts, source: opts.source || "argv" });
    } catch (e) {
      logger.warn?.(`[ReferralIntake] argv capture failed: ${e.message}`);
      return { ok: false, code: null, applied: false, reason: "error", message: MESSAGES.none() };
    }
  }
}

/** Process-wide instance so IPC, boot and second-instance share one stage. */
let _shared = null;
function getSharedIntake(dir) {
  if (!_shared) _shared = new ReferralIntake(dir ? { dir } : {});
  return _shared;
}

/** Test seam only. */
function _resetSharedIntake() {
  _shared = null;
}

module.exports = {
  ReferralIntake,
  getSharedIntake,
  _resetSharedIntake,
  extractCode,
  extractFromArgv,
  isReferralLink,
  messageFor,
  MESSAGES,
  TERMINAL_REASONS,


  FILE_NAME,
  DEFAULT_MAX_AGE_MS,
  STATE_VERSION,
};
