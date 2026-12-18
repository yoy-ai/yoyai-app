"use strict";
// [AME C303] Extracted verbatim from agent.js §3 ACO block (L848-867 pre-cut).
// Factory form (C302 select-model-entry precedent): runAcoTurn({...}) returns
// the acoProcess result; the seam in agent.js re-binds acoResult and owns the
// this._topicCards write-back + didCompress debug (session-state at seam).
// acoProcess import moved here from agent.js L17 (W47 lineage: module-scope
// require so the call can never die on a missing binding).
const { acoProcess } = require("./aco");

/**
 * ACO: Adaptive Context Orchestrator — determines compression tier.
 * Runs every turn using actual token utilization from API response.
 * Returns: promptTier, maxHistoryChars, budgetChars, topicCards, topicShift
 */
function runAcoTurn({
  contextUtilization,
  compressionTier,
  contextProfile,
  history,
  text,
  topicCards,
  contextWindow,
  topicId,
  windowSource,
}) {
  return acoProcess({
    contextUtilization,
    compressionTier,
    contextProfile,
    history,
    newMessage: text,
    topicCards,
    contextWindow,
    topicId,
    windowSource,
  });
}

module.exports = { runAcoTurn };
