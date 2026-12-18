/** attachment-content.js — thin dispatcher [AME C268 -> COMPLEXITY BATCH 1].
 *  Media-class logic lives in ./attachment-content/{image,text,document,fallback}.js,
 *  one async handler over the same ctx (true = consumed). Precedence byte-identical
 *  to the pre-split branch order. Vision-fallback state lives on the agent instance;
 *  the busy-guarded describe (single owner since this split, was duplicated at the
 *  image + PDF-page call sites) is exposed to handlers via ctx. */
"use strict";
const { grantTurnAttachmentPaths } = require("./turn-attachment-grant"); // [2026-12-07] attached paths are readable this turn
const logger = require("../logger");
const fs = require("fs"); // single owner — was re-required 4x inside the loop body
const imageHandler = require("./attachment-content/image");
const textHandler = require("./attachment-content/text");
const docHandler = require("./attachment-content/document");
const { unprocessableHandler, unknownHandler } = require("./attachment-content/fallback");

// [Wave 3] Router-resolved endpoint wins; fallback map covers the known providers —
// anything else must NOT silently use the OpenAI URL and fail on image input.
const FALLBACK_ENDPOINTS = {
  zai: "https://api.z.ai/api/paas/v4", zhipu: "https://api.z.ai/api/paas/v4", "z.ai": "https://api.z.ai/api/paas/v4", "zai-coding": "https://api.z.ai/api/paas/v4",
  google: "https://generativelanguage.googleapis.com/v1beta", anthropic: "https://api.anthropic.com/v1", deepseek: "https://api.deepseek.com/v1", xai: "https://api.x.ai/v1",
  qwen: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1", minimax: "https://api.minimax.io/v1", moonshot: "https://api.moonshot.ai/v1",
};

// Cheapest vision model on the user's CURRENT provider first (zai -> glm-4v-flash FREE).
function armVisionFallback(agent, attachments) {
  if (agent._visionFallbackClient || attachments.length === 0) return;
  try {
    const { VisionClient: _VC } = require("../../tools/vision-client");
    const _sr = require("../../ai/specialist-router");
    const _res = _sr.resolve("vision", { currentProvider: agent.config.provider || "", apiKeys: agent.config.apiKeys || [] });
    if (_res?.apiKey) {
      const _vc = new _VC({ logger: console });
      _vc.setProvider({
        provider: _res.provider, key: _res.apiKey, model: _res.model,
        baseUrl: _res.endpoint || FALLBACK_ENDPOINTS[_res.provider] || "https://api.openai.com/v1",
      });
      agent._visionFallbackClient = _vc;
      logger.info("[SDK:Agent] 🔄 Vision fallback armed: " + _res.provider + "/" + _res.model);
    }
  } catch (_e) {
    logger.debug("[SDK:Agent] Vision fallback client init failed: " + _e.message);
  }
}

// Single owner of the vision-fallback busy-guard: one in-flight describe per
// agent, bounded debug log on error, flag released in finally.
async function describeGuarded(agent, b64, prompt, errLabel) {
  if (!agent._visionFallbackClient || agent._visionFallbackBusy) return null;
  agent._visionFallbackBusy = true;
  try {
    const _d = await agent._visionFallbackClient.describeImage(b64, prompt);
    return _d?.description && _d.description.length > 20 ? _d : null;
  } catch (_e) {
    logger.debug("[SDK:Agent] " + errLabel + ": " + _e.message);
    return null;
  } finally {
    agent._visionFallbackBusy = false;
  }
}

async function buildAttachmentContent(agent, text, attachments, visionSupported = true) {
  const parts = [];
  // [2026-12-07 Charles] Before anything tells the model "use read_file on the paths above", make
  // those exact paths readable for this turn — otherwise read_file refuses them in 3ms whenever
  // 'Access My Files' is OFF (the default). Called with no attachments, it grants nothing.
  grantTurnAttachmentPaths(agent, attachments);
  if (text) parts.push({ type: "text", text });
  if (!visionSupported) armVisionFallback(agent, attachments);
  // 📁 FOLDER MANIFEST (v1.6.1): directories are NEVER inlined as base64 —
  // compact manifest + read_file / list_directory on demand (offload philosophy).
  for (const fm of attachments.filter((a) => a && a.type === "folder-manifest")) {
    const _mb = fm.totalBytes > 1048576 ? (fm.totalBytes / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(fm.totalBytes / 1024)) + " KB";
    parts.push({
      type: "text",
      text:
        "[FOLDER ATTACHED] " + (fm.folderName || "folder") + " — " + (fm.fileCount || 0) + " files, " + _mb +
        (fm.skipped ? " (" + fm.skipped + " system files skipped)" : "") + "\n" + "Saved locally at: " + (fm.inputDir || "") +
        "\n" + (fm.tree || "") + "\n" +
        "All files are on the user's disk. Do NOT ask the user to paste contents — use read_file / list_directory on the paths above to read any file on demand.",
    });
  }
  for (const att of attachments) {
    if (att && att.type === "folder-manifest") continue; // already emitted as manifest text
    const mime = (att.mimeType || "").toLowerCase();
    // [PDF-Vision Fix — restored from 9c1b4bc4] PDFs are NEVER images, even when
    // misclassified upstream (Telegram/WhatsApp cache sets type:"image" on PDF
    // bytes) — PDF bytes to a vision API = "unsupported image" 400.
    const isPdf = mime.includes("pdf") || /\.pdf(\?|#|$)/i.test(att.name || "") || /\.pdf$/i.test(att.path || att.localPath || "");
    const isImage = (att.type === "image" || mime.startsWith("image/")) && !isPdf;
    const isAudio = att.type === "audio" || mime.startsWith("audio/");
    const isVideo = att.type === "video" || mime.startsWith("video/");
    const isDoc = isPdf || mime.includes("document") || mime.includes("text") || mime.includes("spreadsheet") || mime.includes("excel") ||
      mime.includes("csv") || mime.includes("word") || mime.includes("json") || mime.includes("xml") || att.type === "file";
    // BUGFIX: Telegram sets dataUri (base64) + localPath (disk path) + file:// url.
    const source = att.data || att.dataUri || att.url || att.fileUrl || "";
    const ctx = { agent, text, att, mime, source, isPdf, isImage, isAudio, isVideo, isDoc, visionSupported, parts, describeGuarded };
    if (await imageHandler(ctx)) continue;
    if (await textHandler(ctx)) continue;
    if (await unprocessableHandler(ctx)) continue;
    if (await docHandler(ctx)) continue;
    if (await unknownHandler(ctx)) continue;
  }
  return parts.length > 0 ? parts : text;
}

module.exports = { buildAttachmentContent };
