"use strict";
/**
 * Browser Live Card — the chatroom mirror of the BACKEND browser.
 *
 * WHY [Boss directive 2026-12-24]: the backend headless browser is now ALWAYS ON
 * (PR #5526 dual-track router). What was still missing is that the user cannot
 * SEE it work — the only window into browser work was the user's own browser
 * being hijacked mid-task. This module turns backend browsing into ONE chatroom
 * card that the user can watch, and — when a page needs a human (login wall /
 * 2FA) — into an ASK card that pauses and hands the decision back to the user.
 *
 * Contract (pinned by src/tests/unit/browser-live-card.test.js):
 *   1. buildLiveCard() returns a renderable payload — site / what / outcome —
 *      describing ONE shared browser frame, never a tab list.
 *   2. buildLoginAskCard() ALWAYS sets secretHidden:true and offers exactly two
 *      choices: "once" (this time only) and "save" (store in the vault).
 *   3. NO SECRET EVER LEAVES THIS MODULE: a caller's secret field never reaches
 *      the card at all (whitelist copy), and a non-string value in a text field
 *      is DROPPED — never stringified, never JSON-embedded.
 *   4. Never throws — garbage in, minimal card out.
 *
 * Secrets live in credential-vault.js and are only fetched through the
 * credential_lookup tool; this module must never accept or echo one.
 */

const MAX_SITE = 80;
const MAX_WHAT = 120;
const MAX_OUTCOME = 60;
const MAX_ACCOUNT = 80;
const MAX_SCRUB_DEPTH = 4;

const MASK = "••••";
const LIVE_KIND = "browser-live";
const ASK_KIND = "browser-login-ask";
const CHOICES = Object.freeze(["once", "save"]);
const CARD_CHANNEL = "rich-card-ready";

// Structural keys of the card itself. "secretHidden" contains the word "secret"
// but is a BOOLEAN FLAG, not a credential — masking it would hide from the user
// the one thing the card exists to tell them. Both builders hard-code it.
const SAFE_KEYS = new Set([
  "kind",
  "secretHidden",
  "choices",
  "site",
  "what",
  "outcome",
  "account",
  "toolName",
  "reason",
  "step",
  "ts",
]);

// Any other key that could carry a credential — masked on the way out, always.
const SECRET_RE = /(pass(word|wd|phrase)?|secret|token|cookie|authorization|bearer|otp|2fa|pin|cvv|api[-_]?key)/i;

// Text fields accept STRINGS ONLY. An object is never stringified into a card
// field (that is how a credential object would leak as "[object Object]" or as
// embedded JSON) — it collapses to "".
function _clip(s, n) {
  if (s == null) return "";
  const ty = typeof s;
  if (ty !== "string" && ty !== "number" && ty !== "boolean") return "";
  const t = String(s).trim().replace(/\s+/g, " ");
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

function _scrub(value, depth) {
  const d = typeof depth === "number" ? depth : 0;
  if (d > MAX_SCRUB_DEPTH) return MASK;
  if (value === null || value === undefined) return value;
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => _scrub(v, d + 1));
  const out = {};
  for (const k of Object.keys(value)) {
    if (SAFE_KEYS.has(k)) out[k] = _scrub(value[k], d + 1);
    else if (SECRET_RE.test(k)) out[k] = MASK;
    else out[k] = _scrub(value[k], d + 1);
  }
  return out;
}

/**
 * Build the SECRET-FREE card payload from an input object.
 * Only known fields are copied — an unknown caller field never reaches the card.
 * A field spec is [key, max] for text, or [key, 0] for a finite number.
 */
function _card(base, input, fields) {
  const i = input && typeof input === "object" ? input : {};
  const out = Object.assign({}, base);
  for (const [key, max] of fields) {
    if (max > 0) out[key] = _clip(i[key], max);
    else out[key] = Number.isFinite(i[key]) ? i[key] : base[key];
  }
  return _scrub(out);
}

/**
 * One live frame of the backend browser — what it is doing right now.
 * @param {object} input { site, what, outcome, step, ts }
 * @returns {object} renderable card payload (never throws)
 */
function buildLiveCard(input) {
  try {
    return _card({ kind: LIVE_KIND, step: null, ts: Date.now() }, input, [
      ["site", MAX_SITE],
      ["what", MAX_WHAT],
      ["outcome", MAX_OUTCOME],
      ["step", 0],
      ["ts", 0],
    ]);
  } catch (e) {
    console.debug("[browser-live-card] buildLiveCard skipped:", (e && e.message) || e); // fail-open
    return { kind: LIVE_KIND, site: "", what: "", outcome: "", step: null, ts: Date.now() };
  }
}

/**
 * The "I need a human" card: the backend browser stopped at a login wall / 2FA.
 * Always tells the user YOY cannot see the secret, and asks once-only vs save.
 * @param {object} input { site, account, toolName, reason, ts }
 * @returns {object} ask-card payload with secretHidden:true (never throws)
 */
function buildLoginAskCard(input) {
  try {
    return _card({ kind: ASK_KIND, secretHidden: true, choices: CHOICES.slice(), ts: Date.now() }, input, [
      ["site", MAX_SITE],
      ["account", MAX_ACCOUNT],
      ["toolName", MAX_SITE],
      ["reason", MAX_WHAT],
      ["ts", 0],
    ]);
  } catch (e) {
    console.debug("[browser-live-card] buildLoginAskCard skipped:", (e && e.message) || e); // fail-open
    return {
      kind: ASK_KIND,
      site: "",
      account: "",
      toolName: "",
      reason: "",
      secretHidden: true,
      choices: CHOICES.slice(),
      ts: Date.now(),
    };
  }
}

/**
 * Emit a live card through a caller-supplied sender (main → chatroom).
 * @param {function} send (channel, payload) => void
 * @param {object} input see buildLiveCard
 * @returns {object|null} the payload sent, or null when send is unavailable
 */
function emitLiveCard(send, input) {
  try {
    if (typeof send !== "function") return null;
    const payload = buildLiveCard(input);
    send(CARD_CHANNEL, payload);
    return payload;
  } catch (e) {
    console.debug("[browser-live-card] emitLiveCard skipped:", (e && e.message) || e); // fail-open
    return null;
  }
}

/**
 * Emit the login ask card through a caller-supplied sender (main → chatroom).
 * @param {function} send (channel, payload) => void
 * @param {object} input see buildLoginAskCard
 * @returns {object|null} the payload sent, or null when send is unavailable
 */
function emitLoginAskCard(send, input) {
  try {
    if (typeof send !== "function") return null;
    const payload = buildLoginAskCard(input);
    send(CARD_CHANNEL, payload);
    return payload;
  } catch (e) {
    console.debug("[browser-live-card] emitLoginAskCard skipped:", (e && e.message) || e); // fail-open
    return null;
  }
}

module.exports = {
  buildLiveCard,
  buildLoginAskCard,
  emitLiveCard,
  emitLoginAskCard,
  LIVE_KIND,
  ASK_KIND,
  CHOICES,
  CARD_CHANNEL,
  MASK,
  SECRET_RE,
  SAFE_KEYS,
  MAX_SITE,
  MAX_WHAT,
  MAX_OUTCOME,
  MAX_ACCOUNT,
};
