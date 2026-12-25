"use strict";
/**
 * Diagnostics trail — a small, bounded, in-memory record of the most recent
 * tool actions and errors.
 *
 * WHY THIS EXISTS
 * A bug report that only says "it broke" is untraceable. HQ needs to know WHAT
 * the agent was doing (which tool, with what arguments), WHERE it failed (error
 * message + stack head) and WHEN — otherwise the report cannot be reproduced or
 * fixed. This module is the single owner of that trail.
 *
 * INVARIANTS (do not break these):
 *  1. NEVER throws — a diagnostics write must never be able to break a tool call.
 *  2. BOUNDED — fixed ring sizes, oldest entries evicted first. No unbounded growth.
 *  3. NO SECRETS — long strings truncated, token-shaped strings redacted.
 *  4. NO I/O — in-process memory only, so it is cheap and safe to call anywhere.
 */

const MAX_ACTIONS = 25;
const MAX_ERRORS = 10;
const ARG_STR_MAX = 160;
const ERR_STR_MAX = 400;
const MAX_ARG_KEYS = 8;

const _actions = [];
const _errors = [];
// Count of trail writes that failed (should stay 0). A counter, not silence:
// the empty-catch ratchet forbids a bare catch, and a number is diagnosable.
let _dropped = 0;

function _now() {
  return Date.now();
}

/**
 * Redact token-shaped strings and truncate. Defence in depth: the caller should
 * already avoid passing secrets, but a diagnostics sink must never be the leak.
 */
function _redact(value, maxLen) {
  let out;
  try {
    out = value === null || value === undefined ? "" : String(value);
  } catch (_e) {
    return "[unprintable]";
  }
  // common token shapes: OpenAI sk-, GitHub ghp_/gho_/ghs_, Slack xoxb-/xoxp-, generic pk_
  out = out.replace(/\b(?:sk|pk|rk|ghp|gho|ghs|ghu|xoxb|xoxp|xoxa|xoxr)[-_A-Za-z0-9]{10,}/g, "[redacted]");
  // "Authorization: Bearer <token>"
  out = out.replace(/\b(bearer\s+)[A-Za-z0-9._\-]{10,}/gi, "$1[redacted]");
  // key=value / "key":"value" where the key names a secret
  out = out.replace(
    /("?(?:password|passwd|pwd|secret|token|api[_-]?key|apikey|authorization|cookie)"?\s*[:=]\s*)("[^"]*"|[^\s,}]+)/gi,
    '$1"[redacted]"',
  );
  return out.length > maxLen ? out.slice(0, maxLen) + "…" : out;
}

/**
 * Summarise tool arguments without dumping payload bodies (base64 images, whole
 * file contents). Keeps the shape (key names) plus a short, redacted preview.
 */
function summarizeArgs(args) {
  try {
    if (args === null || args === undefined) return "";
    if (typeof args !== "object") return _redact(args, ARG_STR_MAX);
    const keys = Object.keys(args);
    if (keys.length === 0) return "{}";
    const parts = [];
    for (const key of keys.slice(0, MAX_ARG_KEYS)) {
      const raw = args[key];
      let shown;
      if (typeof raw === "string") {
        // Long inline payloads are useless in a trail — record only the size.
        shown = raw.length > ARG_STR_MAX ? `<${raw.length} chars>` : _redact(raw, ARG_STR_MAX);
      } else if (raw === null || raw === undefined) {
        shown = String(raw);
      } else if (typeof raw === "object") {
        shown = Array.isArray(raw) ? `<array ${raw.length}>` : "<object>";
      } else {
        shown = String(raw);
      }
      parts.push(`${key}=${shown}`);
    }
    if (keys.length > MAX_ARG_KEYS) parts.push(`+${keys.length - MAX_ARG_KEYS} more`);
    return parts.join(", ").slice(0, ARG_STR_MAX * 2);
  } catch (_e) {
    return "[unprintable args]";
  }
}

/**
 * Record one tool action.
 * @param {object} entry
 * @param {string} entry.tool   - tool name, e.g. "email_send"
 * @param {object} [entry.args] - raw args (summarised here — never stored raw)
 * @param {boolean} [entry.ok]  - whether the call succeeded
 * @param {number} [entry.ms]   - duration in milliseconds
 * @param {string} [entry.err]  - short error message when ok === false
 */
function recordAction(entry) {
  try {
    const e = entry || {};
    _actions.push({
      t: new Date(_now()).toISOString(),
      tool: _redact(e.tool || "unknown", 60),
      args: summarizeArgs(e.args),
      ok: e.ok !== false,
      ms: typeof e.ms === "number" && isFinite(e.ms) ? Math.round(e.ms) : null,
      err: e.err ? _redact(e.err, ERR_STR_MAX) : null,
    });
    while (_actions.length > MAX_ACTIONS) _actions.shift();
  } catch (_e) {
    _dropped++; // diagnostics must never throw — count instead of crash
  }
}

/**
 * Record one error with a short stack head.
 * @param {object} entry
 * @param {string} entry.message
 * @param {string} [entry.scope]  - where it happened, e.g. "imap-sync"
 * @param {string} [entry.stack]
 * @param {string} [entry.code]
 */
function recordError(entry) {
  try {
    const e = entry || {};
    const stack = e.stack ? String(e.stack).split(/\r?\n/).slice(0, 4).join(" | ") : null;
    _errors.push({
      t: new Date(_now()).toISOString(),
      scope: _redact(e.scope || "unknown", 60),
      message: _redact(e.message || "", ERR_STR_MAX),
      code: e.code ? _redact(e.code, 40) : null,
      stack: stack ? _redact(stack, ERR_STR_MAX * 2) : null,
    });
    while (_errors.length > MAX_ERRORS) _errors.shift();
  } catch (_e) {
    _dropped++; // diagnostics must never throw — count instead of crash
  }
}

/** Snapshot for inclusion in a bug report. Plain JSON-serialisable. */
function snapshot() {
  try {
    return { actions: _actions.slice(), errors: _errors.slice(), dropped: _dropped };
  } catch (_e) {
    return { actions: [], errors: [], dropped: _dropped };
  }
}

/** Test seam. */
function reset() {
  _actions.length = 0;
  _errors.length = 0;
}

module.exports = {
  recordAction,
  recordError,
  summarizeArgs,
  redact: _redact,
  snapshot,
  reset,
  LIMITS: { MAX_ACTIONS, MAX_ERRORS, ARG_STR_MAX, ERR_STR_MAX },
};
