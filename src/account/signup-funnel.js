/**
 * YOY Developer: Signup Funnel — Lazy Registration (Launch Bible v2.0 §3 / §9.2)
 *
 * THE PROMISE
 * -----------
 * "REGISTRATION IS AN OFFER, NOT A WALL."  The app must be fully usable the
 * instant it opens, with ZERO input. Anti-abuse rides on the machine UUID
 * (Layer 1), NOT on email — so the re-download loop dies without ever asking
 * anyone for an address.
 *
 * Layer 1 — Machine UUID (anonymous) — app opens, zero input
 *   enables: 14-day clock, Deep Task counting, anti re-trial
 * Layer 2 — Email (Google / Apple 1-click, or magic link) — only when the
 *   user WANTS something
 *   enables: memory permanent, cross-device, Pro trial, follow-up channel
 *
 * WHAT THIS MODULE DECIDES (and what it must never decide)
 * -------------------------------------------------------
 *  DECIDES: whether the signup offer may be shown *right now* at a natural,
 *           user-initiated moment; and what to say when it is not shown.
 *  NEVER:   pricing, day-counting, trial granting, referral awards, fraud
 *           adjudication, wall rendering. Those belong to plan-catalog /
 *           entitlement-gate / referral-* / entitlement-wall.
 *
 * HARD INVARIANTS
 * ---------------
 *  1. `shouldBlock()` ALWAYS returns false, in every state, forever. The
 *     moment this module can block anything, registration has become a wall.
 *  2. Binding an email NEVER mutates `machineId`. The machine id is the
 *     anti-abuse anchor; if a new email could mint a new identity, a fresh
 *     Google account would restart the 14-day clock and the whole scheme dies.
 *  3. An UNVERIFIED email still works. It is "unbound", not "invalid" — the
 *     user keeps their memory locally and can verify later. We never hold a
 *     password: this flow is 1-click OAuth or magic link only.
 *  4. NEVER SILENT (§9.1). Every exit path returns human copy — including
 *     "you dismissed this a few times, here's where to sign up later". We
 *     never return an empty string.
 *  5. FAIL-SOFT. No method throws. This runs during ordinary product use; an
 *     exception here would break the app far worse than a missed offer.
 */

const fs = require("fs");
const path = require("path");
const logger = require("../runtime/logger.js");
const { resolveAppDataDir, getMachineId: resolveMachineId } = require("./machine-identity.js");
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write.js");

const STATE_VERSION = 1;
const FILE_NAME = "signup-funnel.json";

/** The only moments a signup offer is legitimate — all user-initiated (Bible §3). */
const TRIGGERS = Object.freeze({
  MEMORY_SAVE: "memory-save", // "I want my memory kept"
  SECOND_DEVICE: "second-device", // "I want this on my other computer"
  DEEP_TASK_LIMIT: "deep-task-limit", // ran out of the 5 free tasks today
  PRO_TRIAL: "pro-trial", // wants the 14-day Pro trial (Layer 2 only)
});

const TRIGGER_VALUES = Object.freeze(Object.values(TRIGGERS));

/** Re-nagging is what turns an offer into a wall. One ask per moment per day. */
const DEFAULT_TRIGGER_COOLDOWN_MS = 24 * 60 * 60 * 1000;

/**
 * After the user has said "not now" this many times we stop pitching inline.
 * The wall keeps speaking (that is entitlement-gate's job) — we just stop
 * asking for an account on top of it. A tappable route stays available.
 */
const DEFAULT_MAX_OFFERS = 3;

const MESSAGES = {
  offer: {
    "memory-save": "想記憶永久保存？用 Google 或 Apple 一撳就開通，你而家嘅記憶全部保留。",
    "second-device": "想喺另一部機都用返同一個 YOY？一撳綁定帳戶就得。",
    "deep-task-limit": "今日 5 個 Deep Task 用完喇。開通帳戶可以繼續，你嘅紀錄唔會失去。",
    "pro-trial": "Pro 14 日試用需要綁定帳戶。一撳就得，唔使密碼。",
  },
  verify: "我哋send咗個確認連結去你 email，撳一撳就完成。未確認都用得，只係未可以跨裝置。",
  alreadyBound: "你已經綁定咗帳戶，記憶會永久保存。",
  alreadyVerified: "帳戶已驗證，記憶同設定會跟住你走。",
  quiet: "你之前已經講過暫時唔需要，我唔會再彈出嚟煩你。除時可以喺「設定 → 帳戶」開通。",
  declined: "冇問題，你繼續用，功能唔會停。想開通嘅時候喺「設定 → 帳戶」就得。",
  invalidEmail: "呢個 email 睇落唔完整，可以再檢查一次嗎？",
  unavailable: "暫時綁定唔到帳戶，你嘅使用完全唔受影響，可以遲啲再試。",
  unknownTrigger: "而家唔係提你開通嘅時候，你可以喺「設定 → 帳戶」隨時開通。",
};

/** Never ask for anything beyond the account itself (Bible §3: "ask for the account only"). */
const EMAIL_MAX_LEN = 254;


function _emptyState() {
  return {
    version: STATE_VERSION,
    email: null,
    emailVerified: false,
    firstBoundAt: null,
    lastBoundAt: null,
    provider: null, // google | apple | magic-link
    offersShown: {}, // trigger -> count
    lastOfferedAt: {}, // trigger -> epoch ms
    acceptCount: 0,
    declineCount: 0,
    lastDeclinedAt: null,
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
    logger.debug?.(`[SignupFunnel] State unreadable, starting fresh: ${e.message}`);
  }
  return _emptyState();
}

function _writeState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJsonAtomicSync(file, state); // batch154: dropped save reset offer-history cooldowns
}

/**
 * Shape check only — Supabase is the real verifier, we are not.
 * Rejects obvious junk so we can say something useful instead of failing later.
 */
function normaliseEmail(input) {
  if (typeof input !== "string") return null;
  const raw = input.trim().toLowerCase();
  if (!raw || raw.length > EMAIL_MAX_LEN) return null;
  if (/\s/.test(raw)) return null;
  const at = raw.indexOf("@");
  if (at < 1 || at !== raw.lastIndexOf("@")) return null;
  const local = raw.slice(0, at);
  const domain = raw.slice(at + 1);
  if (!local || !domain) return null;
  if (!domain.includes(".")) return null;
  if (domain.startsWith(".") || domain.endsWith(".") || domain.includes("..")) return null;
  return raw;
}

function isTrigger(value) {
  return typeof value === "string" && TRIGGER_VALUES.includes(value);
}

class SignupFunnel {
  /**
   * @param {{dir?:string, machineId?:string, now?:() => number,
   *          triggerCooldownMs?:number, maxOffers?:number}} [opts]
   */
  constructor(opts = {}) {
    this._dir = opts.dir || null;
    this._explicitMachineId = opts.machineId || null;
    this._now = typeof opts.now === "function" ? opts.now : () => Date.now();
    this._triggerCooldownMs =
      Number.isFinite(opts.triggerCooldownMs) && opts.triggerCooldownMs >= 0
        ? opts.triggerCooldownMs
        : DEFAULT_TRIGGER_COOLDOWN_MS;
    this._maxOffers = Number.isFinite(opts.maxOffers) && opts.maxOffers > 0 ? opts.maxOffers : DEFAULT_MAX_OFFERS;
    this._state = null;
  }

  // ── storage ───────────────────────────────────────────────────────────────

  _file() {
    return path.join(resolveAppDataDir(this._dir, "SignupFunnel"), FILE_NAME);
  }

  _load() {
    if (this._state) return this._state;
    this._state = _readState(this._file());
    return this._state;
  }

  _persist() {
    try {
      _writeState(this._file(), this._state);
      return true;
    } catch (e) {
      // Read-only profile: keep the in-memory offer history so we still never
      // re-nag inside this session. Losing it on restart is an acceptable
      // failure — a missed cooldown is never worse than a crash.
      logger.warn?.(`[SignupFunnel] Persist failed (${e.message}) — continuing in memory`);
      return false;
    }
  }

  /** Machine id is the Layer 1 anchor. Read, never written by this module. */
  getMachineId() {
    if (this._explicitMachineId) return this._explicitMachineId;
    try {
      return resolveMachineId({ dir: this._dir || undefined });
    } catch (e) {
      logger.warn?.(`[SignupFunnel] Machine identity unavailable: ${e.message}`);
      this._explicitMachineId = `ephemeral-${this._now()}`;
      return this._explicitMachineId;
    }
  }

  // ── state ────────────────────────────────────────────────────────────────

  /**
   * Full identity picture for the UI.
   * @returns {{layer:1|2, machineId:string, email:string|null,
   *            emailVerified:boolean, bound:boolean, provider:string|null,
   *            usable:boolean, copy:string}}
   */
  getState() {
    const s = this._load();
    const machineId = this.getMachineId();
    const bound = Boolean(s.email);
    // An unverified email is still a working account: memory stays, only the
    // cross-device extras are held back until verification lands.
    const layer = bound ? 2 : 1;
    let copy;
    if (bound && s.emailVerified) copy = MESSAGES.alreadyVerified;
    else if (bound) copy = MESSAGES.verify;
    else copy = MESSAGES.declined;
    return {
      layer,
      machineId,
      email: s.email || null,
      emailVerified: Boolean(s.email && s.emailVerified),
      bound,
      provider: s.provider || null,
      usable: true,
      copy,
    };
  }

  /**
   * Registration is an offer. This is pinned to false — it exists so callers
   * can assert the invariant instead of re-deriving it and getting it wrong.
   */
  shouldBlock() {
    return false;
  }

  /** What Layer 2 unlocks — used by the offer copy and the account screen. */
  getLayer2Features() {
    return [
      { key: "memory-permanent", label: "記憶永久保存" },
      { key: "cross-device", label: "跨裝置同步" },
      { key: "pro-trial", label: "Pro 14 日試用" },
      { key: "follow-up", label: "跟進通知渠道" },
    ];
  }

  /** Whether the user has parked the offer (declined enough times). */
  isQuiet() {
    const s = this._load();
    return (s.declineCount || 0) >= this._maxOffers;
  }

  /**
   * Decide whether to show the signup offer at this moment.
   *
   * @param {string} trigger one of TRIGGERS
   * @param {{now?:number}} [ctx]
   * @returns {{offer:boolean, reason:string, copy:string, cta:string|null}}
   *   `copy` is ALWAYS a non-empty human sentence (Bible §9.1).
   */
  evaluateOffer(trigger, ctx = {}) {
    const now = Number.isFinite(ctx.now) ? ctx.now : this._now();

    if (!isTrigger(trigger)) {
      return { offer: false, reason: "unknown-trigger", copy: MESSAGES.unknownTrigger, cta: "open-account" };
    }

    const s = this._load();

    if (s.email && s.emailVerified) {
      return { offer: false, reason: "already-verified", copy: MESSAGES.alreadyVerified, cta: null };
    }

    // Bound-but-unverified is a different ask: nudge verification, not signup.
    if (s.email) {
      return { offer: false, reason: "needs-verification", copy: MESSAGES.verify, cta: "verify-email" };
    }

    if (this.isQuiet()) {
      return { offer: false, reason: "quiet", copy: MESSAGES.quiet, cta: "open-account" };
    }

    const last = s.lastOfferedAt?.[trigger] || 0;
    if (last && now - last < this._triggerCooldownMs) {
      return { offer: false, reason: "cooldown", copy: MESSAGES.declined, cta: "open-account" };
    }

    s.offersShown[trigger] = (s.offersShown[trigger] || 0) + 1;
    s.lastOfferedAt[trigger] = now;
    this._persist();

    return {
      offer: true,
      reason: "natural-moment",
      copy: MESSAGES.offer[trigger],
      cta: "sign-up",
      // The entire funnel: Google, Apple, or a magic link. No password, no form.
      methods: ["google", "apple", "magic-link"],
    };
  }

  /**
   * Record the user saying "not now". Never blocks anything.
   * @param {{now?:number}} [ctx]
   */
  recordDecline(ctx = {}) {
    const now = Number.isFinite(ctx.now) ? ctx.now : this._now();
    const s = this._load();
    s.declineCount = (s.declineCount || 0) + 1;
    s.lastDeclinedAt = now;
    this._persist();
    return {
      ok: true,
      quiet: this.isQuiet(),
      copy: MESSAGES.declined,
      usable: true,
    };
  }

  /**
   * Bind an email to THIS machine.
   *
   * Deliberately does NOT touch machineId, the 14-day clock, or any trial
   * state: a new address on the same computer must never mint a new identity
   * (that is the whole anti-re-trial guarantee, Bible §3).
   *
   * @param {string} email
   * @param {{verified?:boolean, provider?:string, now?:number}} [opts]
   * @returns {{ok:boolean, reason?:string, layer:number, bound:boolean,
   *            emailVerified:boolean, machineId:string, copy:string}}
   */
  bindEmail(email, opts = {}) {
    const normalised = normaliseEmail(email);
    const machineId = this.getMachineId();

    if (!normalised) {
      return {
        ok: false,
        reason: "invalid_email",
        layer: this.getState().layer,
        bound: this.getState().bound,
        emailVerified: this.getState().emailVerified,
        machineId,
        copy: MESSAGES.invalidEmail,
      };
    }

    const now = Number.isFinite(opts.now) ? opts.now : this._now();
    const s = this._load();
    const provider = typeof opts.provider === "string" ? opts.provider : "magic-link";
    const verified = opts.verified === true;

    const firstBind = !s.firstBoundAt;
    s.email = normalised;
    s.emailVerified = verified;
    if (firstBind) s.firstBoundAt = now;
    s.lastBoundAt = now;
    s.provider = provider;
    if (verified) s.acceptCount = (s.acceptCount || 0) + 1;

    const persisted = this._persist();

    return {
      ok: true,
      reason: persisted ? "bound" : "bound-memory-only",
      layer: 2,
      bound: true,
      emailVerified: verified,
      provider,
      machineId, // unchanged — the anti-abuse anchor
      firstBind,
      copy: verified ? MESSAGES.alreadyVerified : MESSAGES.verify,
    };
  }

  /** Mark the bound address verified (magic link clicked / OAuth callback). */
  markVerified(opts = {}) {
    const s = this._load();
    if (!s.email) {
      return { ok: false, reason: "not-bound", copy: MESSAGES.declined, layer: 1 };
    }
    s.emailVerified = true;
    if (Number.isFinite(opts.now)) s.lastBoundAt = opts.now;
    this._persist();
    return { ok: true, reason: "verified", layer: 2, emailVerified: true, copy: MESSAGES.alreadyVerified };
  }

  /** Test helper — drop cached state so a temp dir is re-read. */
  _reset() {
    this._state = null;
  }
}

let _shared = null;

/** Process-wide instance (mirrors getSharedIntake in referral-intake). */
function getSharedFunnel(opts) {
  if (!_shared) _shared = new SignupFunnel(opts);
  return _shared;
}

function _resetSharedFunnel() {
  _shared = null;
}

module.exports = {
  SignupFunnel,
  getSharedFunnel,

  normaliseEmail,
  isTrigger,
  TRIGGERS,
  TRIGGER_VALUES,
  MESSAGES,
  FILE_NAME,
  STATE_VERSION,


};
