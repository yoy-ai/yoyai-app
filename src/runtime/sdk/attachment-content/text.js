/** text.js — EXTRACTED TEXT media class [attachment-content COMPLEXITY BATCH 1]. */
"use strict";
const logger = require("../../logger");

async function handle(ctx) {
  const { att, parts } = ctx;
  // [#327 same class] Extraction-ready assets carry their bytes on
  // extraction.text/transcript — reading att.text||att.content alone sent a
  // routed document to the fallback handler as filename-only.
  const body = att.text || att.content || att.extraction?.text || att.extraction?.transcript;
  if (!body) return false;
  const label = att.name ? `📄 [File: ${att.name}]` : "📄 [Attached content]";
  parts.push({ type: "text", text: `${label}\n${body}` });
  logger.debug(`[SDK:Agent] 📄 Doc text: ${att.name || "unnamed"} (${body.length} chars)`);
  return true;
}

module.exports = handle;
