// creative-media-image-providers.js — per-provider image generator adapters
// Extracted verbatim from creative-media-methods.js (AME C510).
// Same-directory extraction — all relative requires resolve identically.
// Applied from within applyCreativeMediaMethods (caller surface unchanged).
// Methods: _imgGenOpenAI/Stability/Together/Fal/Replicate/Google/XAI/Ideogram/Leonardo
// [AME C645] xAI/Ideogram/Leonardo band extracted byte-verbatim to ./creative-media-image-specialists-family.js (band sha256 af6c4b648645eefea30bee1da2cac2c2966e2b16307f5591114eb19ddfdacc30)

const fs = require("fs");
const path = require("path");
const os = require("os");
// Both modules are required unconditionally by tool-executor.js, so they are hard
// deps here too — no defensive try/catch (silent-catch ratchet, W50: 1470 cap).
const logger = require("../runtime/logger");
const { getPath: _getPath } = require("../runtime/paths");
// [debt 2026-11-17, queue 5.0] fs call-sites moved behind the two repo owners:
// scoped-fs (path containment) + atomic-write (torn-write-free writes). Both are
// rule-exempt modules; this file no longer calls fs.* directly.
const { scopedFs } = require("../runtime/util/scoped-fs");
const { writeFileAtomicSync } = require("../runtime/util/atomic-write");
const { applyCreativeMediaStability } = require("./creative-media-stability");
const { applyCreativeImageFluxFamily } = require("./creative-media-image-flux-family");
const { applyCreativeImageSpecialistFamily } = require("./creative-media-image-specialists-family");
// [LAUNCH-READINESS 2026-11-27] ONE write-back owner for both generation cards:
// a failed generation must reach the health state the Capabilities badge reads.
const { recordGenerationFailure } = require("./creative-image-health-writeback");

// [debt 2026-11-18, queue 5.0 ...::29] _imgGenOpenAI CC56 -> thin orchestrator +
// 6 single-owner helpers (_openAiImageModels/_Size/_Fetch/_Persist/_Deliver/
// _Result); bodies moved verbatim, only seams new. GPT_IMAGE_VALID hoisted out of
// the retry loop; imgFileName computed once so phone/name/message can't diverge.
// gpt-image-1 only accepts: 1024x1024, 1024x1536, 1536x1024, auto (map 1792 -> 1536)
const GPT_IMAGE_VALID = new Set(["1024x1024", "1024x1536", "1536x1024", "auto"]);

// v1.5.86 fix: only trust OpenAI-family model names; foreign names
// (imagen-*, gemini-*) skipped so we fall straight to a real OpenAI model.
const _openaiFamily = (x) =>
  typeof x === "string" && (x.startsWith("gpt-image") || x.startsWith("dall-e") || x === "gpt-5.6-luna-image");

function _openAiImageModels(model) {
  return [
    ...(model && _openaiFamily(model) ? [model] : []),
    "gpt-image-2",
    "gpt-image-1.5",
    "gpt-image-1",
    "gpt-image-1-mini",
  ].filter((v, i, a) => a.indexOf(v) === i);
}

function _openAiImageSize(m, size) {
  if (m === "dall-e-2") return "512x512";
  if (m.startsWith("gpt-image") && !GPT_IMAGE_VALID.has(size || "1024x1024")) {
    if (size === "1024x1792") return "1024x1536";
    if (size === "1792x1024") return "1536x1024";
    return "1024x1024";
  }
  return size || "1024x1024";
}

async function _openAiImageFetch(apiKey, models, prompt, size) {
  let data, response, usedModel;
  for (const m of models) {
    usedModel = m;
    // gpt-image: default response is b64_json; DALL-E: default 'url'.
    const bodyObj = { model: m, prompt, n: 1, size: _openAiImageSize(m, size) };
    response = await fetch("https://api.openai.com/v1/images/generations", {
      signal: AbortSignal.timeout(120000),
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(bodyObj),
    });
    data = await response.json();
    if (response.ok) {
      logger.debug(`[ImageGen] OpenAI ${m} success`);
      break;
    }
    logger.debug(`[ImageGen] OpenAI ${m} failed: ${data.error?.message}`);
  }
  if (!response.ok) return { ok: false, error: data.error?.message || `OpenAI API error: ${response.status}` };
  // gpt-image models return b64_json by default, DALL-E returns url
  const imgData = data.data?.[0];
  if (!imgData) return { ok: false, error: "No image data in response" };
  return { ok: true, imgData, usedModel };
}

async function _openAiImagePersist(executor, imgData) {
  let imageUrl,
    filePath = null,
    imageUrlRemote = null; // remote = original HTTPS URL for phone delivery
  if (imgData.b64_json) {
    // Save to file for persistent storage
    const imgDir = _getPath("media", executor.dataDir);
    const mediaRoot = scopedFs(imgDir);
    mediaRoot.ensureDir();
    const fileName = `img_${Date.now()}.png`;
    filePath = mediaRoot.resolve(fileName);
    writeFileAtomicSync(filePath, Buffer.from(imgData.b64_json, "base64"));
    logger.debug(`[ImageGen] Saved gpt-image output to: ${filePath}`);
    // Use data URI for display (guaranteed to work in Electron renderer)
    imageUrl = `data:image/png;base64,${imgData.b64_json}`;
  } else if (imgData.url) {
    const remoteUrl = imgData.url; // preserve for phone delivery
    const cached = await executor._cacheRemoteImageLocally(imgData.url);
    if (cached) {
      imageUrl = cached.dataUri;
      filePath = cached.filePath;
      imageUrlRemote = remoteUrl; // ← keep original HTTPS URL for phone channels
    } else {
      imageUrl = imgData.url;
      imageUrlRemote = imgData.url;
    }
  } else {
    return { error: "No image URL or b64 data in response" };
  }
  return { imageUrl, filePath, imageUrlRemote };
}

// Out-of-band delivery (Option 2 clean arch): send image to desktop/phone via
// _notifyFileSaved — NEVER embed base64 in the tool result (context_length_exceeded on gpt-5.4).
async function _openAiImageDeliver(executor, { filePath, imageUrl, imageUrlRemote, imgFileName }) {
  if (filePath) {
    // v1.6.1 fix: delivery must NEVER turn a successful generation into a failure.
    try {
      await executor._notifyFileSaved(filePath, imgFileName);
    } catch (delivErr) {
      logger.debug("[ImageGen] ⚠️ delivery error (non-fatal, file is saved):", delivErr.message);
    }
    try {
      const key = executor.__pendingImgKey;
      if (executor._genRegistry && key)
        executor._genRegistry().markCompleted(key, { localPath: filePath, url: imageUrlRemote || imageUrl });
    } catch (regErr) {
      logger.debug("[ImageGen] ⚠️ registry mark error (non-fatal):", regErr.message);
    }
  } else if (imageUrlRemote && executor.onFileSaved) {
    // No local file — tell phone to use HTTPS URL directly
    try {
      const resp = await fetch(imageUrlRemote, { signal: AbortSignal.timeout(120000) });
      const buf = Buffer.from(await resp.arrayBuffer());
      const tmpPath = path.join(os.tmpdir(), imgFileName);
      writeFileAtomicSync(tmpPath, buf);
      await executor._notifyFileSaved(tmpPath, imgFileName);
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }
  }
}

// Return CLEAN result — GPT sees only metadata; image delivered out-of-band.
function _openAiImageResult(executor, { filePath, imgFileName }) {
  const result = {
    success: true,
    filePath: filePath || null,
    message: `🎨 Image generated and sent to chat. File: ${imgFileName}`,
  };
  if (filePath)
    result.attachments = [
      { type: "image", path: filePath, name: imgFileName, mimeType: executor._getMimeType(filePath) },
    ];
  return result;
}

function applyCreativeImageProviders(ToolExecutor, deps = {}) {
  applyCreativeMediaStability(ToolExecutor);

  // ── Together/fal/Replicate adapters — verbatim moved to creative-media-image-flux-family.js (AME C627)
  applyCreativeImageFluxFamily(ToolExecutor);
  ToolExecutor.prototype._imgGenOpenAI = async function (apiKey, model, prompt, size) {
    const models = _openAiImageModels(model);
    let fetched = await _openAiImageFetch(apiKey, models, prompt, size);
    if (!fetched.ok) {
      // Badge honesty: the failed call is the ONLY evidence a defunded account gives.
      recordGenerationFailure({ provider: "openai", key: apiKey }, fetched.error);
      return { success: false, error: fetched.error };
    }
    const { imgData, usedModel } = fetched;
    const persisted = await _openAiImagePersist(this, imgData);
    if (persisted.error) return { success: false, error: persisted.error };
    const { imageUrl, filePath, imageUrlRemote } = persisted;
    const imgFileName = filePath ? path.basename(filePath) : `img_${Date.now()}.png`;
    await _openAiImageDeliver(this, { filePath, imageUrl, imageUrlRemote, imgFileName });
    this.telemetry?.logEvent(
      "image_generated",
      {
        provider: "openai",
        model: usedModel,
        resultType: imgData.b64_json ? "b64_json" : "url",
        imageCount: 1,
        filePath: filePath || null,
      },
      { process: "tool-executor", status: "success" },
    );
    return _openAiImageResult(this, { filePath, imgFileName });
  };

  // --- Google Imagen ---
  ToolExecutor.prototype._imgGenGoogle = async (apiKey, model, prompt, size) => {
    // v1.5.86 fix: cross-provider model guard — a foreign model name (e.g.
    // gpt-image-2 from the global default) sent to Google's v1beta endpoint
    // produces "models/<name> is not found for API version v1beta".
    const _isValidGoogleImg = (x) =>
      typeof x === "string" && (x.startsWith("imagen-") || /gemini-[\w.\-]*image/.test(x));
    const m = _isValidGoogleImg(model)
      ? model
      : (() => {
          try {
            const rl = require("../ai/registry-loader");
            const models = rl.getModelsByCategory("image-gen");
            const img = models.find((x) => x.provider === "google");
            return _isValidGoogleImg(img?.modelId) ? img.modelId : "gemini-3.1-flash-image";
          } catch (e) {
            return "gemini-3.1-flash-image";
          }
        })();
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:predict?key=${apiKey}`, {
      signal: AbortSignal.timeout(120000),
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        instances: [{ prompt }],
        parameters: { sampleCount: 1 },
      }),
    });
    const data = await response.json();
    if (!response.ok)
      return {
        success: false,
        error: data.error?.message || `Google API error: ${response.status}`,
      };
    const b64 = data.predictions?.[0]?.bytesBase64Encoded;
    if (b64)
      return {
        success: true,
        imageUrl: `data:image/png;base64,${b64}`,
        message: `![Generated Image](data:image/png;base64,...)\n\nImage generated with Google Imagen!`,
      };
    return { success: false, error: "No image in Google response" };
  };

  // --- xAI/Ideogram/Leonardo specialist adapters — verbatim moved to
  //     creative-media-image-specialists-family.js (AME C645)
  applyCreativeImageSpecialistFamily(ToolExecutor);

  // ============================================
  // SPEECH-TO-TEXT — Windows Speech Recognition
  // ============================================
  // ============================================
  // VIDEO GENERATION — v1.6.4
  // ============================================
}

module.exports = { applyCreativeImageProviders };
