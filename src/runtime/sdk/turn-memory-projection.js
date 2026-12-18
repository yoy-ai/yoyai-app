"use strict";

// [CC-54 carve b1520] Extracted verbatim from agent-run-inner.js runInner §3b
// ("[V6 P2 2026-11-09] ARCHIVE-FIRST PROJECTION — THE LIVE VIEW").
// Zero behaviour change: identical gate predicate, identical order, identical
// logger.debug string, identical nested telemetry try/catch that never throws.
// Value-return contract: { compressedHistory, turnMemoryStatus } — the call
// site re-binds both outer `let`s.
function projectTurnMemory({
  freshSession,
  acoResult,
  compressedHistory,
  dataDir,
  topicContext,
  modelName,
  tier,
  logger,
  turnText,
}) {
  let turnMemoryStatus = null; // [V6 P3] last projected memory numbers (telemetry)
  if (!freshSession && !(acoResult && acoResult.needsReset) && Array.isArray(compressedHistory)) {
    try {
      const _view = require("./live-history-projection").projectForTurn({
        dataDir: dataDir,
        topicContext,
        budgetTokens: acoResult && acoResult.budget > 0 ? acoResult.budget : 0,
        liveMessages: compressedHistory,
        turnText,
      });
      if (_view && Array.isArray(_view.messages) && _view.messages.length > 0) {
        logger.debug(
          `[ACO/V6] projected view: ${_view.messages.length}/${_view.archiveRecords} turns ` +
            `(${Math.round(_view.totals.spent / 1000)}K/${Math.round(_view.totals.budget / 1000)}K tokens, ` +
            `v=${_view.messages.filter((m) => (m._tier || "verbatim") === "verbatim").length})`,
        );
        // [V6 P3 2026-11-09] Persist the honest numbers. Until now these were
        // computed and thrown into a debug line — the user's "記憶力差咗" could
        // never be checked. Telemetry never throws and never blocks a turn.
        try {
          const _tel = require("./memory-telemetry");
          turnMemoryStatus = _tel.buildStatus(_view, { model: modelName, tier });
          _tel.emit(turnMemoryStatus, dataDir);
        } catch (_telErr) {
          // optional: telemetry must never block a turn — status degrades to none
          turnMemoryStatus = null;
        }
        compressedHistory = _view.messages;
      }
    } catch (_projectionErr) {
      logger.debug(`[ACO/V6] live projection skipped: ${_projectionErr.message}`);
    }
  }
  return { compressedHistory, turnMemoryStatus };
}

module.exports = { projectTurnMemory };
