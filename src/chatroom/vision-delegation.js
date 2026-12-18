// vision-delegation.js — when the chat model cannot see, delegate the sight.
//
// WHY THIS EXISTS: a text-only main model (e.g. deepseek) used to receive an
// attached image only as an "[Attached image: ...] extract-only" note — the
// user's screenshot was admitted and then never actually read by anyone. This
// module lets that model answer from the image by asking a vision-capable
// model (chosen from the user's OWN API-key preference order) to describe it,
// and handing the description back as text.
//
// Contract (do not weaken):
//   1. Never throws. Any failure is reported honestly, never fabricated.
//   2. No-op when the main model already supports vision (reason: has-vision).
//   3. No-op when no vision-capable key is configured (reason: no-vision-provider).
//   4. The existing extract-only notes are never removed — this only adds.
const visionDetector = require("../ai/vision-detector");
const { VisionClient, detectVisionProvider } = require("../tools/vision-client");

const MAX_IMAGES = 4;

function _imageList(attachments) {
  return (Array.isArray(attachments) ? attachments : [])
    .filter((a) => a && a.type === "image")
    .filter((a) => a.localPath || a.filePath || a.path || a.url)
    .slice(0, MAX_IMAGES);
}

function _sourceOf(img) {
  return img.localPath || img.filePath || img.path || img.url || null;
}

function _clientFor(apiKeys, provider) {
  const info = detectVisionProvider(apiKeys, provider);
  if (!info || !info.key) return null;
  const client = new VisionClient({
    apiKey: info.key,
    model: info.model,
    provider: info.provider,
    baseUrl: info.baseUrl,
    maxTokens: 600,
    timeout: 30000,
  });
  return client.isConfigured() ? { client, info } : null;
}

/**
 * Describe attached images with a vision-capable model when the active chat
 * model cannot see. Returns { ok, text?, reason?, provider?, model?, count? }.
 */
async function delegateVisionDescription({ provider, model, attachments, apiKeys, context } = {}) {
  const images = _imageList(attachments);
  if (!images.length) return { ok: false, reason: "no-images" };
  if (visionDetector.detect(provider, model || "")) {
    return { ok: false, reason: "main-model-has-vision" };
  }

  const found = _clientFor(apiKeys, provider);
  if (!found) return { ok: false, reason: "no-vision-provider" };

  const { client, info } = found;
  const lines = [];
  let okCount = 0;
  for (const img of images) {
    const src = _sourceOf(img);
    if (!src) continue;
    const name = img.name || img.filename || "image";
    let res = null;
    try {
      res = await client.describeImage(src, context || "");
    } catch (e) {
      res = { description: "", error: e.message };
    }
    if (res && res.description) {
      okCount++;
      lines.push(`- ${name}: ${res.description}`);
    } else {
      lines.push(`- ${name}: (vision model could not read this image: ${res?.error || "unknown error"})`);
    }
  }
  if (!okCount) return { ok: false, reason: "vision-call-failed", provider: info.provider, model: info.model };

  const text =
    `[Vision delegation] The active chat model (${model || provider}) cannot see images, so YOY asked a ` +
    `vision-capable model (${info.provider}/${info.model}) to read the attached image(s):\n` +
    lines.join("\n");

  return { ok: true, text, provider: info.provider, model: info.model, count: okCount };
}

module.exports = { delegateVisionDescription };
