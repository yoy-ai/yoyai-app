/** image.js — IMAGE media class [attachment-content COMPLEXITY BATCH 1].
 *  Vision payload when supported; otherwise OCR (Tesseract), then the agent's
 *  vision-fallback describer, then the "switch model" notice. */
"use strict";
const logger = require("../../logger");
const fs = require("fs");

let _tesseract = null;
try {
  _tesseract = require("tesseract.js");
} catch (e) {
  logger.debug("[SDK:Agent] tesseract unavailable — non-vision OCR skipped: " + e.message);
}

// [Wave 2] Tesseract OCR — trimmed text when confidently readable, else null.
async function ocrText(att, source) {
  if (!_tesseract) return null;
  try {
    logger.debug("[SDK:Agent] 🔍 OCR attempt: " + (att.name || "image") + " (non-vision model)");
    const _imgInput = att.path && fs.existsSync(att.path) ? att.path : source;
    const _ocrRes = await _tesseract.recognize(_imgInput, "eng", { logger: () => {} });
    const _t = (_ocrRes?.data?.text || "").trim();
    return _t.length > 10 ? _t : null;
  } catch (_ocrErr) {
    logger.debug("[SDK:Agent] OCR failed for " + (att.name || "image") + ": " + _ocrErr.message);
    return null;
  }
}

// Vision payload from any source shape: data URI (decoded Buffer), http(s) URL
// (passed through), or file:// / localPath / path (read from disk — direct
// Buffer; the old base64 round-trip was a no-op copy).
function visionPayload(att, source) {
  if (source.startsWith("data:")) {
    const b64m = source.match(/^data:[^;]+;base64,(.+)$/s);
    return b64m ? Buffer.from(b64m[1], "base64") : null;
  }
  if (source.startsWith("http")) return source;
  if (source.startsWith("file://") || att.localPath || att.path) {
    try {
      return fs.readFileSync(att.localPath || att.path || source.replace(/^file:\/\/+/, ""));
    } catch (_e) {
      logger.debug("[SDK:Agent] Could not read image file for vision: " + _e.message);
      return null;
    }
  }
  return null;
}

async function handle(ctx) {
  const { agent, text, att, source, isImage, visionSupported, parts, describeGuarded } = ctx;
  if (!isImage || !(source || att.localPath || att.path)) return false;
  if (!visionSupported) {
    const _ocrText = await ocrText(att, source);
    if (_ocrText) {
      parts.push({ type: "text", text: "[🖼️ " + (att.name || "Image") + " — OCR extracted text:]\n\n" + _ocrText.slice(0, 8000) });
      logger.debug("[SDK:Agent] ✅ OCR success: " + (att.name || "image") + " → " + _ocrText.length + " chars");
      return true;
    }
    // [Wave 3] Vision FALLBACK — translate the image to text via VisionClient.
    if (agent._visionFallbackClient && !agent._visionFallbackBusy) {
      const _vb64 = source.startsWith("data:")
        ? source.replace(/^data:[^;]+;base64,/, "")
        : att.path && fs.existsSync(att.path) ? fs.readFileSync(att.path).toString("base64") : null;
      if (_vb64) {
        const _vdesc = await describeGuarded(agent, _vb64, text, "Vision fallback failed");
        if (_vdesc) {
          const _vp = agent._visionFallbackClient.getProvider(); // 4x duplicate format → one seam
          const _vSrc = _vp.provider + "/" + _vp.model;
          parts.push({ type: "text", text: "[🖼️ " + (att.name || "Image") + " — described by " + _vSrc + ":]\n\n" + _vdesc.description.slice(0, 6000) });
          logger.info("[SDK:Agent] 🔄 Vision fallback: image described by " + _vSrc);
          return true;
        }
      }
    }
    parts.push({ type: "text", text: '[🖼️ Image attached: "' + (att.name || "image") + '" — Your current AI model does not support image viewing. Switch to a vision-capable model in Settings.]' });
    logger.debug("[SDK:Agent] Vision blocked + OCR unavailable");
    return true;
  }
  const imagePayload = visionPayload(att, source);
  if (imagePayload) {
    parts.push({ type: "image", image: imagePayload, mimeType: att.mimeType || "image/jpeg" });
    logger.debug(`[SDK:Agent] 🖼 Vision image: ${att.name || "image"} (${Math.round(source.length / 1024)}KB)`);
  } else {
    parts.push({ type: "text", text: `[📷 Image attached: "${att.name || "image"}" — could not load for vision. Ask user to describe it.]` });
  }
  return true;
}

module.exports = handle;
