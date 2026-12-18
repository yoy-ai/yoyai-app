"use strict";

/**
 * Environmental / infrastructure error classifier (root-cause fix, 2026-09-25).
 *
 * Runtime + environment failures — disk full (ENOSPC), broken pipe (EPIPE),
 * permission errors, network/DNS hiccups, SSH drops, Windows/PowerShell shell
 * errors — are NOT the model spiralling. They must NEVER count toward the agent
 * error-loop abort.
 *
 * Without this, a handful of slow or failed shell commands mid-task pushes the
 * agent past ERROR_LOOP_THRESHOLD and kills an otherwise-healthy run — a major
 * cause of "agent stopped mid-task / stopped responding".
 *
 * IMPORTANT: only genuine INFRASTRUCTURE signatures belong here. Model-fault
 * signatures ("Unknown tool", argument/validation errors, wrong-tool picks)
 * MUST stay out so real spirals are still caught and aborted.
 */

// All patterns are matched case-insensitively against the error string.
const ENV_PATTERNS = [
  // ── timeouts ────────────────────────────────────────────────────────────
  "timed out",
  "timeout",
  "etimedout",
  "esockettimedout",

  // ── network reset / refused / unreachable ───────────────────────────────
  "econnreset",
  "econnrefused",
  "econnaborted",
  "enetunreach",
  "ehostunreach",
  "enetdown",
  "eai_again",
  "socket hang up",
  "connection reset",
  "connection refused",
  "connection closed",
  "network error",
  "connection error",

  // ── DNS ─────────────────────────────────────────────────────────────────
  "enotfound",
  "getaddrinfo",
  "name resolution",

  // ── disk full / quota ───────────────────────────────────────────────────
  "enospc",
  "no space left",
  "disk full",
  "quota exceeded",

  // ── broken pipe / stream closed ─────────────────────────────────────────
  "epipe",
  "broken pipe",

  // ── permissions / filesystem ────────────────────────────────────────────
  "eacces",
  "eperm",
  "permission denied",
  "access is denied",
  "operation not permitted",
  "read-only file system",
  "resource busy",
  "ebusy",

  // ── process / resource exhaustion ───────────────────────────────────────
  "emfile",
  "enfile",
  "eagain",
  "resource temporarily unavailable",

  // ── guard blocks (source / protected zone) ──────────────────────────────
  "blocked",
  "source protection",
  "protected zone",

  // ── SSH ─────────────────────────────────────────────────────────────────
  "kex_exchange_identification",
  "connection closed by",
  "connection reset by",
  "permission denied (publickey)",
  "host key verification failed",

  // ── Windows / PowerShell shell errors ───────────────────────────────────
  "is not recognized as the name of a cmdlet",
  "is not recognized as an internal or external command",
  "the system cannot find the path",
  "the system cannot find the file",
  "cannot find path",
  "access to the path",
  "commandnotfoundexception",
  "itemnotfoundexception",

  // ── generic transient ───────────────────────────────────────────────────
  "temporarily unavailable",
];

/**
 * Return true when the given input represents an environmental/infrastructure
 * failure that should be exempt from the error-loop abort counter.
 *
 * Accepts either a raw string or a tool-result object
 * ({ error, content, message, reason }).
 *
 * @param {string|object} input
 * @returns {boolean}
 */
function isEnvironmentalError(input) {
  let s = "";
  if (typeof input === "string") {
    s = input;
  } else if (input && typeof input === "object") {
    s = String(input.error || input.content || input.message || input.reason || "");
  }
  if (!s) return false;
  const lower = s.toLowerCase();
  return ENV_PATTERNS.some((p) => lower.includes(p));
}

/**
 * Build a stable failure signature for a step's tool results (2026-09-25).
 *
 * Two failures collapse to the same signature when they share the same tool
 * name AND the same normalised error text (paths + digits stripped). Used by
 * the agent error-loop guard: only REPEATED identical failures count toward
 * the abort. A changing signature means the model is still exploring — trying
 * different tools or paths — which is a healthy run, not a stuck loop.
 *
 * @param {Array} toolResults  step.toolResults — [{ result, toolName }]
 * @param {Array} toolCalls    step.toolCalls   — [{ toolName }]
 * @returns {string}           sorted, joined signature
 */
function errorSignature(toolResults, toolCalls) {
  if (!Array.isArray(toolResults) || toolResults.length === 0) return "";
  return toolResults
    .map((r, i) => {
      const res = r && typeof r === "object" ? r.result || {} : {};
      const es = String(res.error || res.content || "");
      const tn = (toolCalls && toolCalls[i] && toolCalls[i].toolName) || (r && r.toolName) || "?";
      const norm = es
        .replace(/\/[\w.\/-]+/g, "<p>")
        .replace(/\d+/g, "#")
        .slice(0, 80);
      return `${tn}|${norm}`;
    })
    .sort()
    .join(";");
}

// ─── Configurable error-loop threshold ─────────────────────────────────────
// The agent aborts after N consecutive ALL-ERROR steps whose failure signature
// repeats. Different apps/installs need different headroom, so this is
// resolvable per-install instead of hard-coded.
//
// Precedence (first valid wins):
//   1. env YOY_ERROR_LOOP_THRESHOLD
//   2. config.advanced.automation.errorLoopThreshold
//   3. config.errorLoopThreshold
//   4. DEFAULT (8)
// Invalid values are ignored (never throws). Result clamped to [3, 100].
const DEFAULT_ERROR_LOOP_THRESHOLD = 8;
const MIN_ERROR_LOOP_THRESHOLD = 3;
const MAX_ERROR_LOOP_THRESHOLD = 100;

function resolveErrorLoopThreshold(config, env) {
  const e = env || (typeof process !== "undefined" ? process.env : null) || {};
  const candidates = [
    e.YOY_ERROR_LOOP_THRESHOLD,
    config && config.advanced && config.advanced.automation ? config.advanced.automation.errorLoopThreshold : undefined,
    config ? config.errorLoopThreshold : undefined,
  ];
  for (const c of candidates) {
    if (c === undefined || c === null || c === "") continue;
    const n = Number.parseInt(String(c).trim(), 10);
    if (!Number.isFinite(n)) continue;
    return Math.min(MAX_ERROR_LOOP_THRESHOLD, Math.max(MIN_ERROR_LOOP_THRESHOLD, n));
  }
  return DEFAULT_ERROR_LOOP_THRESHOLD;
}

module.exports = {
  isEnvironmentalError,
  errorSignature,
  resolveErrorLoopThreshold,
  ENV_PATTERNS,
  DEFAULT_ERROR_LOOP_THRESHOLD,
};
