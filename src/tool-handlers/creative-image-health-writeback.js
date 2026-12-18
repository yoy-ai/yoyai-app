/**
 * creative-image-health-writeback.js — ONE owner for "a generation failure reaches
 * the API health state the UI badge reads".
 *
 * LAUNCH-READINESS 2026-11-27: the Capabilities tab kept showing a green
 * "● OpenAI (auto)" for BOTH Image Generation and Image Editing while both real
 * paths answered
 *   "You have no credits remaining. Add credits to continue using the API at ..."
 * The U6 honesty layer was wired but blind: _quotaBadgeForEntry READS the health
 * state, and nothing ever wrote a generation failure into it — the periodic health
 * probe only exercises a models-level call, which a defunded account still passes.
 *
 * Both surfaces call THIS module so a fix can never cover one card and miss the
 * other (the exact defect the two launch-readiness rows describe).
 *
 * Classified, not blanket: the monitor's own classifier decides the errorType, so
 * a bad prompt stays a bad prompt and only money/identity errors trip the badge.
 * Display-only — routing is untouched; the real call still fails exactly as before.
 */

const logger = require("../runtime/logger");

/** The single health monitor the renderer badges read (api-health:get-status → global.chatroomRelay). */
function _badgeHealthMonitor() {
  const relay = global.chatroomRelay;
  const hm = relay && relay.healthMonitor;
  return hm && typeof hm.reportFailure === "function" && typeof hm._keyId === "function" ? hm : null;
}

/**
 * Record a failed generation/edit against the provider entry that served the call.
 *
 * @param {{provider?:string, key?:string}|null} entry key entry (or {provider,key})
 * @param {string} errorText raw provider error text (e.g. the no-credits message)
 * @returns {boolean} true when a health record was updated
 */
function recordGenerationFailure(entry, errorText) {
  try {
    const hm = _badgeHealthMonitor();
    if (!hm || !entry || !entry.key) return false;
    const keyId = hm._keyId({ provider: entry.provider || "unknown", key: entry.key });
    if (!keyId) return false;
    hm.reportFailure(keyId, String(errorText || "generation failed"));
    logger.debug(`[ImageGen] health write-back ${keyId}: ${String(errorText || "").slice(0, 120)}`);
    return true;
  } catch (err) {
    // Display-only path: a health write must never turn a generation error into a throw.
    logger.debug("[ImageGen] health write-back failed (non-fatal):", err && err.message);
    return false;
  }
}

module.exports = { recordGenerationFailure };
