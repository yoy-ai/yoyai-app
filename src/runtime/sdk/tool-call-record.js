"use strict";
// [AME Cycle 368] Extracted VERBATIM from agent.js L1475-L1482 (the tool-call debug
// log, the de-duplicated tool-name push, and the action-ledger call-record try/catch,
// all inside `case "tool-call"`). Behaviour identical: mutates the caller's tool-name
// array in place and returns nothing. The caller keeps its own clearTimeout /
// _touchProgress seams untouched. Identifiers below are unchanged from the
// pre-extraction source.
function recordToolCall(chunk, toolsUsed, _actionLedger, logger) {
  logger.debug(`[SDK:Agent] Tool call: ${chunk.toolName}`);
  if (!toolsUsed.includes(chunk.toolName)) toolsUsed.push(chunk.toolName);
  // Self-verification: record tool call in action ledger
  try {
    _actionLedger.recordCall(chunk.toolName, chunk.input || chunk.args);
  } catch (_) {
    if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
  }
}

module.exports = { recordToolCall };
