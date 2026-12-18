"use strict";
// [AME Cycle 366] Extracted verbatim from agent.js L1502-1514 (PHASE 2: tool-result
// attachment collection). Behaviour identical: mutates the caller's `attachments` array
// in place and returns nothing. The object-guard / Array.isArray / optional-path checks and
// the debug log line are byte-for-byte the pre-extraction code -- identifiers unchanged.
function collectToolAttachments(chunk, attachments, logger) {
  // ── PHASE 2: Extract attachments from tool result ──────────────
  // Tool executor returns structured attachments in the result object
  if (chunk.output && typeof chunk.output === "object" && chunk.output.attachments) {
    const toolAttachments = chunk.output.attachments;
    if (Array.isArray(toolAttachments)) {
      for (const att of toolAttachments) {
        if (att?.path) {
          attachments.push(att);
          logger.debug(`[SDK:Agent] 📎 Attachment collected: ${att.type} — ${att.name || att.path}`);
        }
      }
    }
  }
}

module.exports = { collectToolAttachments };
