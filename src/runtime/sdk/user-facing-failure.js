"use strict";

/**
 * user-facing-failure.js — the SINGLE owner of every string YOY shows a user
 * when a turn does not complete.
 *
 * Policy (launch 2026-12-13, Boss directive):
 *   The user sees the RESULT, never the diagnosis.
 *   No "Error:", no "⚠️", no "provider is busy", no "both paths failed",
 *   no tool names, no error counts, no "permission issue", no
 *   "Auto-switching" banner. Those are internal facts; they belong in the log,
 *   not in the reply. No competitor advertises its own weak spots to the user.
 *
 *   A reply is never empty: an empty string makes relay.js fall through to the
 *   "No AI configured" branch, which is both false and worse than a calm line.
 *
 *   Actionable lines (billing / auth / model) keep the ONE lever the user can
 *   pull; they drop the alarm framing.
 */

/** A turn produced no reply (provider stalled / all attempts exhausted). */
const RETRY = "That reply didn't come back. Send it again and I'll complete it.";

/** A turn stopped part-way (loop guard / tool-error guard / internal). */
const INCOMPLETE = "That task didn't finish. Send it again and I'll take a different route.";

/** No usable key at all — only the user can fix this one. */
const NEEDS_KEY = "Add your API key in Settings → API Keys and I'll get started.";

/** Key exists but is out of credit / over its window cap. */
const BILLING = "That key is out of credit. Top up or add a new key in Settings → API Keys and I'll continue.";

/** Key exists but the provider rejected it. */
const AUTH = "That key wasn't accepted. Add or switch keys in Settings → API Keys and I'll continue.";

/** Model not found / deprecated. */
const CONFIG = "That model isn't available right now. Pick another in Settings → API Keys and I'll continue.";

/**
 * Tokens that must NEVER appear in a user-facing string. Used by the policy
 * gate test; also handy for any future sanitiser.
 */
const LEAK_TOKENS = Object.freeze([
  "⚠️",
  "Error:",
  "provider is busy",
  "rate-limited",
  "both paths failed",
  "both the primary",
  "consecutive tool errors",
  "Tools tried",
  "provider stopped responding",
  "Auto-switching",
  "primary model unavailable",
]);

/**
 * True when `text` still leaks an internal diagnostic to the user.
 * @param {string} text
 * @returns {boolean}
 */
function leaksDiagnostic(text) {
  const s = String(text == null ? "" : text);
  return LEAK_TOKENS.some((t) => s.includes(t));
}

module.exports = {
  RETRY,
  INCOMPLETE,
  NEEDS_KEY,
  BILLING,
  AUTH,
  CONFIG,
  LEAK_TOKENS,
  leaksDiagnostic,
};
