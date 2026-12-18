"use strict";
/**
 * once-log.js — single owner for bounded once-per-site failure traces.
 *
 * Mechanical debt fix (debt beat 2026-11-16). Failure class: an EMPTY catch block
 * (zero statements, comment only) destroys the error entirely. The caller then
 * proceeds with a stale/undefined value and the failure surfaces far from its
 * cause — or never. Three such sites lived in src/tools with no shared owner.
 *
 * Bounded by construction, twice over:
 *   1. first occurrence per site only (Set membership) — a hot retry loop cannot
 *      flood the log with the same failure;
 *   2. hard ceiling on distinct sites (MAX_SITES) — a pathological caller cannot
 *      grow the bookkeeping map without limit.
 *
 * Deliberately NOT wrapped in try/catch: src/runtime/logger.js already guards its
 * own sinks (see w1110 note: "the dead log-sink try shell was removed"). Adding a
 * guard here would recreate exactly the silent catch this module exists to remove.
 */

const logger = require("./logger");

const MAX_SITES = 200;
const _seen = new Set();

/**
 * Log the first occurrence of a per-site failure, then stay silent.
 * @param {string} site  stable site id, e.g. "popup-dispatcher:reqFirst:consent-guard.js"
 * @param {Error|*} err  the swallowed error (message is what matters)
 * @returns {boolean} true if this call logged (first occurrence), false if bounded out
 */
function noteOnce(site, err) {
  if (typeof site !== "string" || site === "") return false;
  if (_seen.has(site) || _seen.size >= MAX_SITES) return false;
  _seen.add(site);
  const msg = err && err.message ? err.message : String(err === undefined ? "unknown" : err);
  logger.debug(`[once-log] ${site} (first occurrence only):`, msg);
  return true;
}

/** Test-only: reset the bounded bookkeeping. */
function _resetForTest() {
  _seen.clear();
}

module.exports = { noteOnce, _resetForTest, MAX_SITES };
