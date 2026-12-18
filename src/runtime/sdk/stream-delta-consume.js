"use strict";
/**
 * AME C369 — streaming delta consumers.
 * Extracted VERBATIM from src/runtime/sdk/agent.js L1441-1466 (26 L / 1,174 B pre-cut).
 *
 * Contract:
 *  • `_resetIdleTimer()` stays at the CALL SITE (seam rule C361→C368): watchdog arming
 *    must remain visible inside the stream loop. `reasoning-end` never reset it — still doesn't.
 *  • `thinkText` is a run()-owned `let` (11 refs) → RETURNED, never written here.
 *  • `fullText` is a run()-owned `let` (60 refs) → caller passes an appender, so the
 *    order TTFB-stamp → fullText → onStream is byte-identical to the original.
 *  • `_stageT` is a run()-owned object → mutated in place, exactly as before.
 */

/** reasoning-delta: was `thinkText += chunk.delta || chunk.textDelta || ""` */
function appendReasoningDelta(thinkText, chunk) {
  return thinkText + (chunk.delta || chunk.textDelta || "");
}

/** reasoning-end: was `if (thinkText) logger.debug(...)` */
function logReasoningEnd(thinkText, logger) {
  if (thinkText) logger.debug(`[SDK:Agent] 💭 Thinking captured: ${thinkText.length} chars`);
}

/** text-delta: was `chunk.text` → TTFB → fullText += → onStream */
function consumeTextDelta(chunk, _stageT, appendText, onStream) {
  const delta = chunk.text || "";
  if (!_stageT.llmFirstToken) _stageT.llmFirstToken = Date.now(); // [speed-p0] TTFB
  if (!delta) return;
  appendText(delta);
  if (onStream) onStream(delta);
}

module.exports = { appendReasoningDelta, logReasoningEnd, consumeTextDelta };
