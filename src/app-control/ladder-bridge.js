/**
 * ladder-bridge.js — W7: share the automation ladder with app-control.
 * ─────────────────────────────────────────────────────────────────────────
 * WHY: W1-W6 built the escalation ladder (orchestrator + verifier + failure
 * patterns + recipe read-back) but W6 only wired it into the `a11y_click`
 * TOOL. `use_app` — the primary app-control entry point — dispatched straight
 * to the app executor, so app actions got: no verification, no failure-pattern
 * ingestion (cross-agent learning missed app-control failures), no recipe
 * recording, and no automatic escalation.
 *
 * This module is a tiny process-local handoff: tool-executor publishes its
 * wired ladder here; app-control consults it before falling back to the
 * proven direct executor.
 *
 * Invariants (must hold or the feature is a net loss):
 *   - ADVISORY ONLY: routeThroughLadder() NEVER throws and NEVER blocks the
 *     direct path. Any failure, timeout or missing ladder returns null so the
 *     caller proceeds exactly as before.
 *   - No ladder published  =>  zero behaviour change (pre-W7 semantics).
 *   - Pure in-memory: no I/O, no timers, no side effects.
 *
 * License: YOY Proprietary
 */

"use strict";

let _ladder = null;

/** Publish the wired automation ladder (null/undefined clears it). */
function setLadder(ladder) {
  _ladder = ladder && typeof ladder.execute === "function" ? ladder : null;
  return _ladder;
}

/** Current ladder, or null when none is published. */
function getLadder() {
  return _ladder;
}

/** Clear the published ladder (tests / shutdown). */
function clearLadder() {
  _ladder = null;
  return null;
}

/**
 * Try the ladder. Returns the orchestrator result on success, or null when
 * there is no ladder / it failed / it threw — callers must treat null as
 * "use the direct path" and never surface an error because of it.
 *
 * @param {{action: string, target?: string, app?: string, text?: string}} request
 * @returns {Promise<object|null>}
 */
async function routeThroughLadder(request) {
  const ladder = _ladder;
  if (!ladder || !request || typeof request !== "object") return null;
  try {
    const res = await ladder.execute(request);
    if (res && res.success) return res;
    return null; // ladder ran but did not succeed -> direct path decides
  } catch (_) {
    return null; // advisory subsystem must never break a live action
  }
}

module.exports = { setLadder, getLadder, clearLadder, routeThroughLadder };
