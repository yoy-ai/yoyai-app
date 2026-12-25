/**
 * telegram-consent.js — One-tap Approve/Deny consent for Telegram (W37)
 *
 * Mission: PC Automation × Multi-Browser.
 *
 * THE PROBLEM THIS SOLVES
 * -----------------------
 * Every sensitive action (building a browser-profile clone, launching the real
 * profile with a debug port) needs the user's permission. Until now the only
 * way to grant it was to TYPE "yes" into chat, which the agent then had to
 * interpret — slow, ambiguous, and easy to get wrong.
 *
 * This module turns that into ONE TAP: an inline-keyboard message with
 * [✅ Approve] [❌ Deny]. The tap is authenticated, persisted, and auditable.
 *
 * DESIGN NOTE — WHY THIS IS NON-BLOCKING
 * --------------------------------------
 * The Telegram poll loop does `await handleUpdate(update)`. If a tool call
 * blocked on a promise waiting for the user's tap, the poll loop would stall
 * and the callback_query carrying that tap could never be fetched — a
 * self-inflicted deadlock until timeout.
 *
 * So sending a prompt NEVER blocks. Instead:
 *   1. Tool returns CONSENT_REQUIRED → caller sends the buttons (this module).
 *   2. User taps Approve → a time-limited GRANT is written to disk.
 *   3. Caller re-runs the tool → consent is satisfied by the grant.
 *
 * Grants are persisted, so the flow also survives an app restart.
 *
 * HARD RULES
 * ----------
 *  1. Never throws — every entry point returns a structured result.
 *  2. Fail-closed — a callback from any chat other than the configured owner is
 *     rejected. Unknown / expired / malformed ids are rejected.
 *  3. Deny is recorded explicitly (not silently ignored) so the caller can stop
 *     cleanly instead of retrying a refused action.
 *  4. Grant check is expiry-aware; an expired grant is treated as absent.
 */

const chatroomFs = require("./chatroom-fs");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write.js");
const { cardLabels } = require("../runtime/card-labels");

// Single owner for the uniform consent-failure envelope. Contract: byte-identical
// to the inline twins it replaced (#3959/#3964 policy); site-specific contracts
// (extra fields) stay inline at their call sites by design.
const _ipcFail = (e) => ({ ok: false, error: e.message });

/** Scopes we currently understand. Open-ended by design, but documented. */
const SCOPES = {
  BROWSER_PROFILE_CLONE: "browser-profile-clone",
  BROWSER_REAL_PROFILE: "browser-real-profile",
};

/**
 * Per-site consent scopes are DYNAMIC: `site:<origin-key>` (e.g. "site:github.com").
 * Deliberately NOT enumerated in SCOPES — the key space is every website the user
 * visits. A tap on a site prompt writes straight into site-consent-store
 * (always / once / deny) instead of the global grant file (Boss, 2026-12-13).
 */
const SITE_SCOPE_PREFIX = "site:";

function isSiteScope(scope) {
  return String(scope || "")
    .trim()
    .startsWith(SITE_SCOPE_PREFIX);
}

function siteKeyFromScope(scope) {
  const s = String(scope || "").trim();
  return isSiteScope(s) ? s.slice(SITE_SCOPE_PREFIX.length) : "";
}

/**
 * Normalise a URL-or-host into the canonical `site:<key>` scope. Reuses the
 * store's own originKey so the scope key and the stored decision key can never
 * diverge ("https://GitHub.com/x" -> "site:github.com").
 */
function siteScope(site) {
  const raw = String(site || "").trim();
  if (!raw) return "";
  let key = "";
  try {
    const store = require("../tools/site-consent-store");
    // Accept BOTH a full URL and a bare host, and converge on the store's own
    // origin key ("https://github.com"): a URL-derived scope and a host-derived
    // scope must never become two different keys for one website.
    const asUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
    key = store.originKey(asUrl) || "";
  } catch (e) {
    key = "";
  }
  if (!key) key = raw; // last resort: still a stable, non-empty key
  return SITE_SCOPE_PREFIX + key;
}

/** Pending prompt lifetime — a stale button press should not still work. */
const DEFAULT_PENDING_TTL_MS = 5 * 60 * 1000;

/** How long an approval stays valid before the user must approve again. */
const DEFAULT_GRANT_TTL_MS = 24 * 60 * 60 * 1000;

/** Telegram caps callback_data at 64 BYTES. "yoyc:a:" + 16 hex = 23. Safe. */
const CALLBACK_PREFIX = "yoyc";

// ── Storage ─────────────────────────────────────────────────────────────────

/**
 * Where grants live. Env override exists so tests never touch real state.
 */
function grantsPath() {
  if (process.env.YOY_CONSENT_GRANTS_PATH) return process.env.YOY_CONSENT_GRANTS_PATH;
  // [AME v3 2026-10-28] Per-instance consent storage. The hardcoded EricChan-Data
  // default meant David/Brian instances read and wrote ONE shared consent file,
  // so a grant given to one agent silently authorised the others.
  const _root = process.env.YOY_DATA_ROOT || process.env.YOY_DATA_DIR;
  if (_root) return path.join(_root, "consent-grants.json");
  const _inst = process.env.YOY_INSTANCE || "EricChan";
  return path.join(os.homedir(), "YOY", _inst + "-Data", "consent-grants.json");
}

/** Read the grants map. Returns {} on any problem (never throws). */
function readGrants() {
  try {
    const p = grantsPath();
    if (!chatroomFs.existsSync(p)) return {};
    const raw = chatroomFs.readFileSync(p, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed;
  } catch (_e) {
    return {};
  }
}

/**
 * Write the grants map atomically. Returns { ok, error? }.
 *
 * [AME batch157] OLD: fixed dot-tmp suffix scratch + ONE un-retried renameSync
 * (disease lineage batch74..156 - Windows AV/indexer EPERM/EACCES/EBUSY on the
 * rename). A failed write returned {ok:false} AFTER the decision was made, so a
 * dropped REVOKE resurrected the grant on the next readGrants() - fail-OPEN on
 * this module HARD RULE 2 ("fail-closed"): a revoked browser-profile scope
 * stayed usable until TTL (24h). A dropped grant merely forced a re-approve.
 * Two overlapping writers (grantConsent + hasGrant expiry-tidy) also collided
 * on the shared fixed name - peer threw ENOENT, its save silently lost.
 * Cure: shared writeJsonAtomicSync (batch83 util: unique pid+ts+rand scratch +
 * bounded 10x EPERM/EACCES/EBUSY rename retry ~426ms worst; util also mkdirs).
 * On final throw the OLD file stays intact. Contract kept: never throws,
 * structured {ok,error} return (HARD RULE 1).
 */
function writeGrants(grants) {
  try {
    writeJsonAtomicSync(grantsPath(), grants, 2);
    return { ok: true };
  } catch (e) {
    return _ipcFail(e);
  }
}

/**
 * Persist an approval for `scope`.
 * @returns {{ok:boolean, grant?:object, error?:string}}
 */
function grantConsent(scope, opts = {}) {
  try {
    const key = String(scope || "").trim();
    if (!key) return { ok: false, error: "scope is required" };
    const ttlMs = Number.isFinite(opts.ttlMs) ? opts.ttlMs : DEFAULT_GRANT_TTL_MS;
    const now = Date.now();
    const grant = {
      scope: key,
      grantedAt: new Date(now).toISOString(),
      grantedBy: opts.grantedBy != null ? String(opts.grantedBy) : null,
      channel: opts.channel || "telegram",
      expiresAt: new Date(now + ttlMs).toISOString(),
      expiresAtMs: now + ttlMs,
    };
    const grants = readGrants();
    grants[key] = grant;
    const w = writeGrants(grants);
    if (!w.ok) return { ok: false, error: w.error };
    return { ok: true, grant };
  } catch (e) {
    return _ipcFail(e);
  }
}

/** True when a non-expired grant exists for `scope`. */
function hasGrant(scope) {
  try {
    const key = String(scope || "").trim();
    if (!key) return false;
    const g = readGrants()[key];
    if (!g) return false;
    const exp = Number(g.expiresAtMs || Date.parse(g.expiresAt || 0));
    if (!Number.isFinite(exp) || exp <= Date.now()) {
      // Expired — tidy it up so the file does not grow stale entries.
      const grants = readGrants();
      delete grants[key];
      writeGrants(grants);
      return false;
    }
    return true;
  } catch (_e) {
    return false;
  }
}

/** Return the stored grant (or null). Does not delete on expiry. */
function getGrant(scope) {
  try {
    const g = readGrants()[String(scope || "").trim()];
    if (!g) return null;
    const exp = Number(g.expiresAtMs || Date.parse(g.expiresAt || 0));
    if (!Number.isFinite(exp) || exp <= Date.now()) return null;
    return g;
  } catch (_e) {
    return null;
  }
}

/** Remove a grant. */
function revokeConsent(scope) {
  try {
    const key = String(scope || "").trim();
    const grants = readGrants();
    if (!(key in grants)) return { ok: true, removed: false };
    delete grants[key];
    const w = writeGrants(grants);
    return w.ok ? { ok: true, removed: true } : { ok: false, error: w.error };
  } catch (e) {
    return _ipcFail(e);
  }
}

/** List all currently-valid grants. */
function listGrants() {
  const out = [];
  const grants = readGrants();
  const now = Date.now();
  for (const key of Object.keys(grants)) {
    const g = grants[key];
    const exp = Number(g.expiresAtMs || Date.parse(g.expiresAt || 0));
    if (Number.isFinite(exp) && exp > now) out.push(g);
  }
  return out;
}

// ── Pending prompts (in-memory) ─────────────────────────────────────────────
//
// A pending entry exists purely so a tap can be matched to the exact request
// that produced it (stale buttons, replayed taps, wrong-scope approvals).

const _pending = new Map();

/** Create a pending prompt. Returns { id, expiresAtMs }. */
function createPending(opts = {}) {
  const id = crypto.randomBytes(8).toString("hex");
  const ttlMs = Number.isFinite(opts.ttlMs) ? opts.ttlMs : DEFAULT_PENDING_TTL_MS;
  const now = Date.now();
  _pending.set(id, {
    id,
    scope: String(opts.scope || "").trim(),
    chatId: opts.chatId != null ? String(opts.chatId) : null,
    question: opts.question || "",
    createdAtMs: now,
    expiresAtMs: now + ttlMs,
    status: "pending", // pending | approved | denied | expired
  });
  _sweepPending();
  return { id, expiresAtMs: now + ttlMs };
}

/** Fetch a pending entry, marking it expired when past TTL. Returns null if unknown. */
function getPending(id) {
  const p = _pending.get(String(id || ""));
  if (!p) return null;
  if (p.status === "pending" && p.expiresAtMs <= Date.now()) p.status = "expired";
  return p;
}

/**
 * Resolve a pending prompt.
 * @returns {{ok:boolean, entry?:object, error?:string, code?:string}}
 */
function resolvePending(id, approved) {
  const p = getPending(id);
  if (!p) return { ok: false, code: "UNKNOWN_CONSENT", error: "Unknown or already-consumed consent id." };
  if (p.status === "expired") return { ok: false, code: "CONSENT_EXPIRED", error: "This consent prompt has expired." };
  if (p.status !== "pending") {
    return { ok: false, code: "CONSENT_ALREADY_RESOLVED", error: `Already ${p.status}.` };
  }
  p.status = approved ? "approved" : "denied";
  p.resolvedAtMs = Date.now();
  return { ok: true, entry: p };
}

/** Drop resolved/expired entries so the map cannot grow unbounded. */
function _sweepPending() {
  const cutoff = Date.now();
  for (const [id, p] of _pending) {
    const stale = p.expiresAtMs <= cutoff || p.status !== "pending";
    // Keep resolved entries briefly so a double-tap gets a clear answer.
    const resolvedLongAgo = p.resolvedAtMs && cutoff - p.resolvedAtMs > 60 * 1000;
    if ((stale && p.status === "expired") || resolvedLongAgo) _pending.delete(id);
  }
}

/** Test/ops helper — clear in-memory pending state. */
function _resetPending() {
  _pending.clear();
}

// ── Keyboard + callback payloads ────────────────────────────────────────────

/**
 * Inline keyboard with Approve / Deny for a pending id.
 * @returns {{inline_keyboard: Array<Array<object>>}}
 */
function buildConsentKeyboard(id) {
  const L = cardLabels();
  return {
    inline_keyboard: [
      [
        { text: L.approve, callback_data: `${CALLBACK_PREFIX}:a:${id}` },
        { text: L.deny, callback_data: `${CALLBACK_PREFIX}:d:${id}` },
      ],
    ],
  };
}

/**
 * Three-way keyboard for a PER-SITE prompt — "Always allow" / "Allow once" /
 * "Not now". Global prompts keep the pinned two-way keyboard: their bytes are
 * asserted by the #3959 contract and a global grant has no "once" form.
 */
function buildSiteConsentKeyboard(id) {
  const L = cardLabels();
  return {
    inline_keyboard: [
      [
        { text: L.alwaysAllow, callback_data: `${CALLBACK_PREFIX}:a:${id}` },
        { text: L.allowOnce, callback_data: `${CALLBACK_PREFIX}:o:${id}` },
      ],
      [{ text: L.notNow, callback_data: `${CALLBACK_PREFIX}:d:${id}` }],
    ],
  };
}

/** Keyboard shown after a decision — no buttons, just the outcome. */
function buildResolvedKeyboard(approved) {
  const L = cardLabels();
  return {
    inline_keyboard: [[{ text: approved ? L.approved : L.denied, callback_data: `${CALLBACK_PREFIX}:noop` }]],
  };
}

/**
 * Parse callback_data.
 * @returns {{action:"approve"|"deny"|"noop", id:string}|null}
 */
function parseCallbackData(data) {
  const raw = String(data || "").trim();
  if (!raw.startsWith(CALLBACK_PREFIX + ":")) return null;
  // Strip the "yoyc:" prefix, then split at the FIRST colon only, so an id may
  // itself contain colons without breaking the parse.
  const rest = raw.slice(CALLBACK_PREFIX.length + 1);
  // The "resolved" keyboard uses a 2-segment payload ("yoyc:noop") -- it must be
  // recognised BEFORE any 3-segment check, or every settled prompt replies with a
  // spurious "unrecognised button" warning.
  if (rest === "noop") return { action: "noop", id: "" };
  const idx = rest.indexOf(":");
  if (idx <= 0) return null;
  const tag = rest.slice(0, idx);
  const id = rest.slice(idx + 1);
  if (!id) return null;
  if (tag === "a") return { action: "approve", id };
  if (tag === "o") return { action: "once", id };
  if (tag === "d") return { action: "deny", id };
  return null;
}

/** Human-readable PER-SITE prompt body. Deterministic so it is testable. */
function buildSiteConsentMessage(opts = {}) {
  const site = String(opts.site || "").trim();
  const lines = ["🔐 *Use your browser for this site?*", ""];
  lines.push(`Site: *${site}*`);
  if (opts.question) lines.push("", String(opts.question).trim());
  lines.push(
    "",
    "_YOY will use your logged-in browser profile for this site only._",
    "_Tap a button below — no typing needed._",
  );
  return lines.join("\n");
}

/** Human-readable prompt body. Kept deterministic so it is testable. */
function buildConsentMessage(opts = {}) {
  const question = String(opts.question || "May YOY proceed?").trim();
  const details = opts.details ? String(opts.details).trim() : "";
  const lines = ["🔐 *Permission needed*", "", question];
  if (details) lines.push("", details);
  lines.push("", "_Tap a button below — no typing needed._");
  return lines.join("\n");
}

// ── High-level orchestration ────────────────────────────────────────────────

/**
 * Send a consent prompt and return IMMEDIATELY (never blocks the poll loop).
 *
 * @param {object} sender      Adapter with `sendWithKeyboard(text, markup)`.
 * @param {object} opts        { scope, question, details, chatId, ttlMs }
 * @returns {Promise<{ok:boolean, id?:string, expiresAtMs?:number, error?:string}>}
 */
async function sendConsentPrompt(sender, opts = {}) {
  try {
    if (!sender || typeof sender.sendWithKeyboard !== "function") {
      return { ok: false, error: "sender.sendWithKeyboard is required" };
    }
    const scope = String(opts.scope || "").trim();
    if (!scope) return { ok: false, error: "scope is required" };

    const { id, expiresAtMs } = createPending({
      scope,
      chatId: opts.chatId,
      question: opts.question,
      ttlMs: opts.ttlMs,
    });
    const text = buildConsentMessage({ question: opts.question, details: opts.details });
    const keyboard = buildConsentKeyboard(id);

    const sent = await sender.sendWithKeyboard(text, keyboard, { plain: true });
    if (sent && sent.ok === false) {
      // The prompt never reached the user — make sure no phantom approval exists.
      _pending.delete(id);
      return { ok: false, error: sent.error || "failed to send consent prompt" };
    }
    return { ok: true, id, expiresAtMs, scope };
  } catch (e) {
    return _ipcFail(e);
  }
}

/**
 * Send a PER-SITE one-tap prompt (Always allow / Allow once / Not now).
 * Mirrors sendConsentPrompt — returns immediately, never blocks the poll loop.
 *
 * @param {object} sender  Adapter with `sendWithKeyboard(text, markup)`.
 * @param {object} opts    { site, question, chatId, ttlMs }
 * @returns {Promise<{ok:boolean, id?:string, scope?:string, site?:string, error?:string}>}
 */
async function sendSiteConsentPrompt(sender, opts = {}) {
  try {
    if (!sender || typeof sender.sendWithKeyboard !== "function") {
      return { ok: false, error: "sender.sendWithKeyboard is required" };
    }
    const scope = siteScope(opts.site);
    if (!scope || scope === SITE_SCOPE_PREFIX) {
      return { ok: false, error: "site is required" };
    }
    const { id, expiresAtMs } = createPending({
      scope,
      chatId: opts.chatId,
      question: opts.question,
      ttlMs: opts.ttlMs,
    });
    const siteKey = siteKeyFromScope(scope);
    const text = buildSiteConsentMessage({ site: siteKey, question: opts.question });
    const keyboard = buildSiteConsentKeyboard(id);
    const sent = await sender.sendWithKeyboard(text, keyboard, { plain: true });
    if (sent && sent.ok === false) {
      // The prompt never reached the user — make sure no phantom approval exists.
      _pending.delete(id);
      return { ok: false, error: sent.error || "failed to send consent prompt" };
    }
    return { ok: true, id, expiresAtMs, scope, site: siteKey };
  } catch (e) {
    return _ipcFail(e);
  }
}

/**
 * Handle an inbound callback_query (button tap).
 *
 * @param {object} cbq           Telegram callback_query object.
 * @param {object} opts          { expectedChatId }
 * @returns {{ok:boolean, code?:string, action?:string, scope?:string, error?:string}}
 */
function handleCallbackQuery(cbq, opts = {}) {
  try {
    if (!cbq || typeof cbq !== "object") return { ok: false, code: "BAD_CALLBACK" };

    const parsed = parseCallbackData(cbq.data);
    if (!parsed) return { ok: false, code: "BAD_CALLBACK_DATA", error: "Unrecognised button." };
    if (parsed.action === "noop") return { ok: true, action: "noop" };

    // Fail-closed chat gate: only the configured owner may approve anything.
    const fromChat = cbq.message && cbq.message.chat ? String(cbq.message.chat.id) : "";
    const expected = opts.expectedChatId != null ? String(opts.expectedChatId) : "";
    if (!expected || fromChat !== expected) {
      return {
        ok: false,
        code: "UNAUTHORISED_CALLBACK",
        error: "This button does not belong to the configured owner chat.",
      };
    }

    const entry = getPending(parsed.id);
    if (!entry) return { ok: false, code: "UNKNOWN_CONSENT", error: "Unknown or already-consumed approval." };
    if (entry.scope && !String(entry.scope).length) {
      return { ok: false, code: "BAD_SCOPE", error: "Prompt has no scope." };
    }

    // "once" is an APPROVAL that must NOT persist — resolve as approved so the
    // prompt cannot be re-tapped, then the site branch records "once" below.
    if (parsed.action === "once" && !isSiteScope(entry.scope)) {
      return { ok: false, code: "ONCE_NOT_SUPPORTED", error: "This prompt has no 'Allow once' option." };
    }
    const approvedTap = parsed.action === "approve" || parsed.action === "once";
    const resolved = resolvePending(parsed.id, approvedTap);
    if (!resolved.ok) return { ok: false, code: resolved.code, error: resolved.error };

    // PER-SITE prompt (site:<origin>) — the tap IS the decision. Write it straight
    // into site-consent-store so the retry needs no second question.
    if (isSiteScope(entry.scope)) {
      const site = siteKeyFromScope(entry.scope);
      const store = require("../tools/site-consent-store");
      if (parsed.action === "once") {
        store.allowOnce(site);
        return { ok: true, action: "once", scope: entry.scope, site, siteDecision: "once" };
      }
      if (parsed.action === "approve") {
        store.allowAlways(site);
        return { ok: true, action: "always", scope: entry.scope, site, siteDecision: "always" };
      }
      store.deny(site);
      return { ok: true, action: "deny", scope: entry.scope, site, siteDecision: "deny" };
    }

    if (parsed.action === "approve") {
      const granted = grantConsent(entry.scope, { grantedBy: fromChat, channel: "telegram" });
      if (!granted.ok) return { ok: false, code: "GRANT_WRITE_FAILED", error: granted.error };
      return { ok: true, action: "approve", scope: entry.scope, grant: granted.grant };
    }

    return { ok: true, action: "deny", scope: entry.scope };
  } catch (e) {
    return { ok: false, code: "CONSENT_HANDLER_ERROR", error: e.message };
  }
}

// ── Diagnostics ─────────────────────────────────────────────────────────────

/** Snapshot used by diagnostics + the capability screen. Never throws. */
function describeConsentState() {
  const grants = listGrants();
  return {
    path: grantsPath(),
    activeGrants: grants.length,
    grants: grants.map((g) => ({ scope: g.scope, expiresAt: g.expiresAt, grantedBy: g.grantedBy })),
    pendingPrompts: Array.from(_pending.values()).filter((p) => p.status === "pending").length,
    scopes: SCOPES,
  };
}

module.exports = {
  SCOPES,

  // storage
  grantsPath,
  readGrants,
  grantConsent,
  hasGrant,

  revokeConsent,

  // pending
  createPending,
  getPending,
  resolvePending,
  _resetPending,
  // keyboards
  buildConsentKeyboard,
  buildResolvedKeyboard,
  parseCallbackData,

  // per-site (dynamic scope: site:<origin>)
  SITE_SCOPE_PREFIX,
  isSiteScope,
  siteKeyFromScope,
  siteScope,
  buildSiteConsentKeyboard,
  buildSiteConsentMessage,
  sendSiteConsentPrompt,

  // orchestration
  sendConsentPrompt,
  handleCallbackQuery,
  // diagnostics
  describeConsentState,
};
