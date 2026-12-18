/**
 * video-edit-family.js — Video Editing (V2V) band extracted from
 * tools/video-gen.js (AME C578), byte-verbatim.
 *
 * Owns editVideo(): the video-to-video edit dispatch (openai/sora, fal/kling,
 * runway, google/veo) with its own per-provider request/poll loops.
 * runTool("video_edit", ...) in video-gen.js delegates here — callers
 * (creative-media-methods.js x2) are unchanged, they only know runTool.
 *
 * [P0 2026-11-04] fs/path are used by the fal V2V upload path but were never required
 * (the upload try/catch swallowed the ReferenceError into "upload error").
 * ctx contract (all five are hoisted function declarations in the host,
 * passed explicitly — no closure capture of host module scope):
 *   httpsPost(url, body, headers) -> Promise<object>
 *   httpsGet(url, headers)        -> Promise<object>
 *   poll(url, headers, condition, intervalMs, maxMs) -> Promise<object|null>
 *   validateModel(provider, model, fallback) -> string
 *   generateFal({apiKey, model, prompt, duration, imageUrl}) -> Promise<object>
 *   (fal/kling edit rides the same generation endpoint as image-to-video)
 *
 * User-keyed service: API keys always come from the user's saved config;
 * provider hosts are sanctioned in llm-routing-guard ALLOWLIST (same entry
 * rationale as video-gen.js).
 *
 * [CX-REFACTOR 2026-11-18] editVideo cognitive complexity 67 -> low double
 * digits: provider branches extracted to module-level helpers (_editSora,
 * _normalizeKlingModel, _uploadToFalStorage, _editKlingFal, _editRunway,
 * _editVeo), bodies byte-verbatim, deps passed explicitly (same
 * no-closure-capture philosophy as the ctx contract above). No threshold
 * change, no eslint-disable.
 */
const fs = require("fs");
const path = require("path");

// ── openai/sora V2V: submit with input_reference → poll → url ──
// (byte-verbatim body from the original editVideo "openai"/"sora" case)
async function _editSora(deps, a) {
  const { httpsPost, poll } = deps;
  const { apiKey, model, prompt, style, videoUrl } = a;
  // Sora 2 supports video editing via input_reference
  const m = model || "sora-2";
  const body = {
    model: m,
    prompt,
    input_reference: videoUrl,
    size: "1920x1080",
    seconds: 5,
  };
  if (style) body.style = style;

  const res = await httpsPost("https://api.openai.com/v1/videos", body, { Authorization: "Bearer " + apiKey });
  if (res.status !== 200) {
    return {
      ok: false,
      error: "OpenAI Sora V2V error " + res.status + ": " + JSON.stringify(res.body).substring(0, 200),
    };
  }
  const videoId = res.body?.id;
  if (!videoId) return { ok: false, error: "No video ID from Sora" };

  const result = await poll(
    "https://api.openai.com/v1/videos/" + videoId,
    { Authorization: "Bearer " + apiKey },
    (r) => r.body?.status === "completed" || r.body?.status === "failed",
    10000,
    300000,
  );
  if (!result) return { ok: false, error: "Sora V2V timed out after 5 minutes" };
  if (result.body?.status === "failed") return { ok: false, error: result.body?.error || "Sora V2V failed" };
  const url = result.body?.url || result.body?.output?.url;
  if (!url) return { ok: false, error: "No video URL from Sora V2V" };
  return { ok: true, url, provider: "openai", model: m };
}

// ── Kling model normalization: remap t2v/i2v suffix → V2V variant, fix
//    broken "koling-v1.5" default (byte-verbatim from the fal/kling case) ──
function _normalizeKlingModel(model) {
  let m = model || "fal-ai/kling-video/v2.1/standard/video-to-video";
  if (!m.includes("video-to-video")) {
    m = m.replace(/text-to-video$/, "video-to-video").replace(/image-to-video$/, "video-to-video");
  }
  if (!m.includes("video-to-video")) {
    m = "fal-ai/kling-video/v2.1/standard/video-to-video";
  }
  return m;
}

// ── fal storage upload for local video files (byte-verbatim try/catch
//    block). Returns { ok, videoRef } or { ok: false, error }. ──
// fal's REST upload endpoint returns `true` on success (no body URL);
// the file is served at https://v3.fal.media/files/{target_path}.
async function _uploadToFalStorage(apiKey, videoUrl) {
  try {
    const FormData = require("form-data");
    const form = new FormData();
    form.append("file_upload", fs.createReadStream(videoUrl));
    const uploadRes = await new Promise((resolve, reject) => {
      form.submit(
        {
          host: "api.fal.ai",
          path: "/v1/serverless/files/file/local/videos/" + path.basename(videoUrl),
          protocol: "https:",
          headers: { Authorization: "Key " + apiKey },
        },
        (err, res) => {
          if (err) return reject(err);
          let raw = "";
          res.on("data", (d) => {
            raw += d;
          });
          res.on("end", () => {
            try {
              resolve(JSON.parse(raw));
            } catch (e) {
              resolve({ error: raw });
            }
          });
        },
      );
    });
    let videoRef = uploadRes?.url || uploadRes?.file_url || null;
    if (!videoRef && uploadRes === true) {
      videoRef = "https://v3.fal.media/files/videos/" + path.basename(videoUrl);
    }
    if (!videoRef) {
      return { ok: false, error: "Kling V2V upload failed: " + JSON.stringify(uploadRes).substring(0, 200) };
    }
    return { ok: true, videoRef };
  } catch (e) {
    return { ok: false, error: "Kling V2V upload error: " + e.message };
  }
}

// ── fal/kling V2V: normalize model → upload local source if needed →
//    queue submit → poll status → fetch response (byte-verbatim flow) ──
async function _editKlingFal(deps, a) {
  const { httpsPost, httpsGet, poll } = deps;
  const { apiKey, model, prompt, style, videoUrl } = a;
  // Kling via fal supports video-to-video (V2V)
  // ── Model normalization: the saved Capabilities-tab model is usually a
  // text-to-video path (fal-ai/kling-video/v2.1/standard/text-to-video).
  // fal's V2V endpoint requires the video-to-video variant — remap the
  // suffix. Also fixes the broken "koling-v1.5" default (typo).
  const m = _normalizeKlingModel(model);

  // ── Video source: fal requires a public URL or data URI. Local files
  // (or a local download of a generated video) must be uploaded to fal
  // storage first — 13MB+ is far too large for a base64 data URI.
  let videoRef = videoUrl;
  if (videoUrl && !/^https?:\/\//.test(videoUrl)) {
    const up = await _uploadToFalStorage(apiKey, videoUrl);
    if (!up.ok) return { ok: false, error: up.error };
    videoRef = up.videoRef;
  }

  const submitRes = await httpsPost(
    "https://queue.fal.run/" + m,
    {
      prompt,
      video_url: videoRef,
      duration: "5",
      ...(style ? { style } : {}),
    },
    { Authorization: "Key " + apiKey },
  );
  if (submitRes.status !== 200) {
    return {
      ok: false,
      error: "Kling V2V error " + submitRes.status + ": " + JSON.stringify(submitRes.body).substring(0, 200),
    };
  }
  const requestId = submitRes.body?.request_id;
  if (!requestId) return { ok: false, error: "No request_id from Kling V2V" };

  // Use fal's OWN status_url/response_url from the submit response —
  // same critical fix as generateFal (commit 7e376db6). The constructed
  // queue.fal.run/<nested-model>/requests/<id>/status URL 405s for
  // nested paths; fal returns the correct short-base URL.
  const _statusUrl =
    submitRes.body?.status_url || "https://queue.fal.run/fal-ai/kling-video/requests/" + requestId + "/status";
  const _responseUrl =
    submitRes.body?.response_url || "https://queue.fal.run/fal-ai/kling-video/requests/" + requestId + "/response";

  const result = await poll(
    _statusUrl,
    { Authorization: "Key " + apiKey },
    (r) => r.body?.status === "COMPLETED" || r.body?.status === "FAILED",
    8000,
    300000,
  );
  if (!result) return { ok: false, error: "Kling V2V timed out" };
  if (result.body?.status === "FAILED") return { ok: false, error: result.body?.error || "Kling V2V failed" };

  const finalRes = await httpsGet(_responseUrl, { Authorization: "Key " + apiKey });
  const url = finalRes.body?.video?.url || finalRes.body?.output?.video?.url || finalRes.body?.video_url;
  if (!url) return { ok: false, error: "No video URL from Kling V2V" };
  return { ok: true, url, provider: "fal", model: m };
}

// ── runway Gen-4.5 V2V: image_to_video submit → task poll → output url ──
async function _editRunway(deps, a) {
  const { httpsPost, poll, validateModel } = deps;
  const { apiKey, model, prompt, style, videoUrl } = a;
  // Runway Gen-4.5 supports video-to-video
  const m = validateModel("runway", model, "gen4_5"); // [TOOLS-02 F7] was phantom "gen4-5"
  const res = await httpsPost(
    "https://api.dev.runwayml.com/v1/image_to_video",
    {
      model: m,
      promptText: prompt,
      inputVideo: videoUrl,
      duration: 5,
      ...(style ? { style } : {}),
    },
    { Authorization: "Bearer " + apiKey, "X-Runway-Version": "2024-11-06" },
  );
  if (res.status !== 200) {
    return {
      ok: false,
      error: "Runway V2V error " + res.status + ": " + JSON.stringify(res.body).substring(0, 200),
    };
  }
  const id = res.body?.id;
  if (!id) return { ok: false, error: "No task ID from Runway" };

  const result = await poll(
    "https://api.dev.runwayml.com/v1/tasks/" + id,
    { Authorization: "Bearer " + apiKey },
    (r) => r.body?.status === "SUCCEEDED" || r.body?.status === "FAILED",
    8000,
    300000,
  );
  if (!result) return { ok: false, error: "Runway V2V timed out" };
  if (result.body?.status === "FAILED") return { ok: false, error: "Runway V2V failed" };
  const url = result.body?.output?.[0] || result.body?.artifacts?.[0]?.url;
  if (!url) return { ok: false, error: "No video URL from Runway V2V" };
  return { ok: true, url, provider: "runway", model: m };
}

// ── google/veo V2V: conversational editing predictLongRunning → poll op ──
async function _editVeo(deps, a) {
  const { httpsPost, poll } = deps;
  const { apiKey, model, prompt, videoUrl } = a;
  // Google Veo 3 — V2V via conversational editing API
  const m = model || "veo-3.1-generate-preview";
  const res = await httpsPost(
    "https://generativelanguage.googleapis.com/v1beta/models/" + m + ":predictLongRunning?key=" + apiKey,
    {
      instances: [{ prompt, videoUri: videoUrl }],
      parameters: { durationSeconds: "5", aspectRatio: "16:9" },
    },
    {},
  );
  if (res.status !== 200) {
    return {
      ok: false,
      error: "Google Veo V2V error " + res.status + ": " + JSON.stringify(res.body).substring(0, 200),
    };
  }
  const opName = res.body?.name;
  if (!opName) return { ok: false, error: "No operation name from Google Veo" };

  const result = await poll(
    "https://generativelanguage.googleapis.com/v1beta/" + opName + "?key=" + apiKey,
    {},
    (r) => r.body?.done === true,
    10000,
    300000,
  );
  if (!result) return { ok: false, error: "Google Veo V2V timed out" };
  if (result.body?.error) return { ok: false, error: result.body.error.message || "Google Veo V2V failed" };
  const sample = result.body?.response?.generateVideoResponse?.generatedSamples?.[0];
  const videoUri = sample?.video?.uri;
  if (!videoUri) return { ok: false, error: "No video URI from Google Veo V2V" };
  return { ok: true, url: videoUri + "&key=" + apiKey, provider: "google", model: m };
}

function applyVideoEditFamily(ctx) {
  const { httpsPost, httpsGet, poll, validateModel, generateFal } = ctx;
  async function editVideo(args) {
    const { provider, apiKey, model, prompt, style, videoUrl } = args || {};
    if (!apiKey) return { ok: false, error: "No API key provided for video editing" };
    if (!prompt) return { ok: false, error: "No edit instructions provided" };
    if (!videoUrl) return { ok: false, error: "No video URL provided for editing" };

    const prov = (provider || "openai").toLowerCase();
    const deps = { httpsPost, httpsGet, poll, validateModel };
    const a = { apiKey, model, prompt, style, videoUrl };

    switch (prov) {
      case "openai":
      case "sora":
        return _editSora(deps, a);
      case "fal":
      case "kling":
        return _editKlingFal(deps, a);
      case "runway":
        return _editRunway(deps, a);
      case "google":
      case "veo":
        return _editVeo(deps, a);
      default:
        return {
          ok: false,
          error:
            "Video editing (V2V) not supported for provider: " + prov + ". Supported: openai, google, fal, runway.",
        };
    }
  }
  return { editVideo };
}

module.exports = { applyVideoEditFamily };
