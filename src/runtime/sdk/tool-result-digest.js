"use strict";
// [AME Cycle 367] Extracted VERBATIM from agent.js L1487-L1501 (tool-result digest
// collection, preview log line, and the action-ledger record try/catch). Behaviour
// identical: mutates the caller's digest array in place, returns nothing. The caller
// keeps its own idle-timer / progress seams and the C366 attachment seam untouched.
// Identifiers below are unchanged from the pre-extraction source.
function recordToolResultDigest(chunk, _toolResultDigest, _actionLedger, logger) {
  // [2026-10-28] PRODUCER FIX — String(obj) produced "[object Object]" garbage
  // that poisoned lesson evidence for ALL agents (consumer fix 2026-09-20
  // never saw objects because they were stringified HERE upstream).
  const _ser = (v) => (v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
  const preview = _ser(chunk.output || chunk.result).slice(0, 80);
  // [2026-09-13] Collect bounded tool-result digests for lesson extraction
  if (_toolResultDigest.length < 6) {
    _toolResultDigest.push({
      tool: chunk.toolName || "unknown",
      output: _ser(chunk.output || chunk.result).slice(0, 300),
    });
  }
  logger.debug(`[SDK:Agent] Tool result: ${chunk.toolName} → ${preview}`);
  // Self-verification: record tool result in action ledger
  try {
    _actionLedger.recordResult(chunk.toolName, chunk);
  } catch (_) {
    if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
  }
}

module.exports = { recordToolResultDigest };
