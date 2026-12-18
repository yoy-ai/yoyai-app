/** fallback.js — acknowledgement family [attachment-content COMPLEXITY BATCH 1]. */
"use strict";
const logger = require("../../logger");

async function unprocessableHandler(ctx) {
  const { att, isAudio, isVideo, parts } = ctx;
  if (isAudio) {
    parts.push({ type: "text", text: `[🎵 Audio file attached: "${att.name || "audio"}" (${att.mimeType || "unknown format"}). I cannot play or transcribe audio files directly. If you need me to work with the content, please provide a transcript or text summary.]` });
    logger.debug(`[SDK:Agent] 🎵 Audio: ${att.name || "audio"} — not processable`);
    return true;
  }
  if (isVideo) {
    parts.push({ type: "text", text: `[🎬 Video file attached: "${att.name || "video"}" (${att.mimeType || "unknown format"}). I cannot play or view video files directly. If you need me to work with the content, please provide screenshots or a text description.]` });
    logger.debug(`[SDK:Agent] 🎬 Video: ${att.name || "video"} — not processable`);
    return true;
  }
  return false;
}

async function unknownHandler(ctx) {
  const { att, parts } = ctx;
  if (!att.name) return false;
  parts.push({ type: "text", text: `[📎 File attached: "${att.name}" (${att.mimeType || att.type || "unknown"}). I may not be able to process this file type. If you need me to work with it, please paste the content directly.]` });
  logger.debug(`[SDK:Agent] 📎 Unknown: ${att.name}`);
  return true;
}

module.exports = { unprocessableHandler, unknownHandler };
