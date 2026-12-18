"use strict";
// [AME C372] Freshness QGate post-response safety net — extracted VERBATIM
// from agent.js (was L1639-1656, 1122B). Zero behaviour change: the try/catch,
// log texts, comment contract and local identifiers below are byte-identical to
// the original block. Pure function of (text, toolsUsed, logger) — zero this-deps.

function flagStaleAnswer({ text, toolsUsed, logger }) {
  // ── Freshness QGate: post-response safety net ──────────────────────
  // If the query was time-sensitive but NO live-lookup tool ran (LLM
  // ignored the pre-flight directive), append an honest disclaimer so
  // the user is never silently misled by stale training data.
  // Boss directive 13 Sep 2026: never answer realtime questions from memory.
  try {
    const _fg2 = require("../../tools/freshness-gate.js");
    const _staleNote = _fg2.buildStaleDisclaimer(text, toolsUsed);
    if (_staleNote) {
      // Boss directive 14 Sep 2026: NEVER append this to the user's reply.
      // Kept as a log signal only — the pre-flight directive still enforces
      // live lookups. (buildStaleDisclaimer returns "" unless explicitly
      // re-enabled via YOY_SHOW_STALE_DISCLAIMER=1.)
      logger.warn("[FreshnessGate] Time-sensitive answer delivered WITHOUT live lookup (logged only)");
    }
  } catch (fgErr2) {
    logger.debug("[FreshnessGate:safety] Non-fatal: " + fgErr2.message);
  }
}

module.exports = { flagStaleAnswer };
