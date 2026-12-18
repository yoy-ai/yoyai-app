/**
 * video-gen.js — YOY Video Generation Tool
 * Supports: MiniMax (Hailuo), fal.ai (Kling/Wan/Hunyuan/MiniMax), Runway Gen-4,
 *           Google Veo, OpenAI Sora, Replicate
 *
 * CRITICAL FIX (2026-08-07): Each provider method now validates the model
 * parameter — if it doesn't belong to this provider, uses its own default.
 * Prevents cross-provider model contamination (e.g. dall-e-3 → Google Veo).
 */

const https = require("https");
const fs = require("fs");
const path = require("path");

// [LaneB 2026-11-09] same money-path visibility rule as music-gen: non-JSON
// provider bodies and unreadable local images used to degrade SILENTLY.
// Count + warn once per process; every fail-open return value is UNCHANGED.
const laneBCounters = { nonJsonProviderBody: 0, localImageToDataUriFailed: 0 };
function warnNonJsonProviderBody(e, url) {
  laneBCounters.nonJsonProviderBody++;
  if (!globalThis.__yoyVideoGenNonJsonWarned) {
    globalThis.__yoyVideoGenNonJsonWarned = true;
    console.warn("[VideoGen] ⚠️ provider returned non-JSON body — falling back to raw body:", url, "—", (e && e.message) || e);
  }
}

// Convert a local file path to a base64 data URI for providers that require public URLs (e.g. fal.ai)
function localImageToDataURI(filePath) {
  try {
    const expanded = filePath.startsWith("~") ? path.join(process.env.USERPROFILE || process.env.HOME, filePath.slice(1)) : filePath;
    const buf = fs.readFileSync(expanded);
    const ext = path.extname(expanded).slice(1).toLowerCase() || "png";
    const mime = ext === "jpg" || ext === "jpeg" ? "jpeg" : ext === "webp" ? "webp" : "png";
    return "data:image/" + mime + ";base64," + buf.toString("base64");
  } catch (e) {
    // [LaneB 2026-11-09] unreadable local image used to silently degrade to
    // text-only generation — count + warn once; null return (fail-open) unchanged.
    laneBCounters.localImageToDataUriFailed++;
    if (!globalThis.__yoyVideoGenImageUriWarned) {
      globalThis.__yoyVideoGenImageUriWarned = true;
      console.warn("[VideoGen] ⚠️ localImageToDataURI failed — continuing without an image:", (e && e.message) || e);
    }
    return null;
  }
}

const PROVIDER_MODELS = {
  google: ["veo-3.1-generate-preview", "veo-3.1-fast-generate-preview", "veo-3.1", "veo"],
  openai: ["sora-2", "sora-2-pro"],
  runway: ["gen4_5", "gen4_turbo", "gen4_standard"],
  fal: [
    "fal-ai/kling",
    "fal-ai/wan",
    "fal-ai/hunyuan",
    "fal-ai/minimax",
    "fal-ai/luma",
    "fal-ai/haiper",
    "fal-ai/pixverse",
    "fal-ai/vidu",
    "fal-ai/veo",
    "fal-ai/seedance",
  ],
};

function validateModel(provider, model, fallback) {
  if (!model) return fallback;
  const known = PROVIDER_MODELS[provider];
  if (!known) return fallback;
  const lower = model.toLowerCase();
  if (known.some((k) => lower.includes(k))) return model;
  return fallback;
}

function httpsPost(url, body, headers) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const data = JSON.stringify(body);
    const opts = {
      hostname: parsed.hostname,
      port: 443,
      path: parsed.pathname + parsed.search,
      method: "POST",
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) },
    };
    Object.assign(opts.headers, headers || {});
    const req = https.request(opts, (res) => {
      let raw = "";
      res.on("data", (d) => {
        raw += d;
      });
      res.on("end", () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(raw) });
        } catch (e) {
          warnNonJsonProviderBody(e, url);
          resolve({ status: res.statusCode, body: raw });
        }
      });
    });
    req.on("error", reject);
    // [TOOLS-02 F1] socket timeout — hung provider must reject, not hang forever
    req.setTimeout(120000, () => req.destroy(new Error("video-gen request timed out")));
    req.write(data);
    req.end();
  });
}

function httpsGet(url, headers) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const opts = {
      hostname: parsed.hostname,
      port: 443,
      path: parsed.pathname + parsed.search,
      method: "GET",
      headers: headers || {},
    };
    const req = https.request(opts, (res) => {
      let raw = "";
      res.on("data", (d) => {
        raw += d;
      });
      res.on("end", () => {
        try {
          resolve({ status: res.statusCode, body: JSON.parse(raw) });
        } catch (e) {
          warnNonJsonProviderBody(e, url);
          resolve({ status: res.statusCode, body: raw });
        }
      });
    });
    req.on("error", reject);
    req.setTimeout(120000, () => req.destroy(new Error("video-gen request timed out")));
    req.end();
  });
}

async function poll(url, headers, condition, intervalMs, maxMs) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    await new Promise((r) => setTimeout(r, intervalMs));
    const res = await httpsGet(url, headers);
    if (res.status === 200 && condition(res)) return res;
  }
  return null;
}

// ── MiniMax / Hailuo ──────────────────────────────────────────────────────────
async function generateMiniMax({ apiKey, prompt, duration, style, imageUrl }) {
  const modelId = "video-01";
  const body = { model: modelId, prompt, duration: Math.min(duration || 5, 10), style: style || "anime" };
  // Image-to-video: MiniMax Hailuo accepts a subject_reference image (photo-to-video)
  if (imageUrl) {
    let refUrl = imageUrl;
    if (!refUrl.startsWith("http") && !refUrl.startsWith("data:")) {
      const dataURI = localImageToDataURI(imageUrl);
      if (!dataURI) return { ok: false, error: "Could not read local image file: " + imageUrl };
      refUrl = dataURI;
    }
    body.subject_reference = [{ type: "character", url: refUrl }];
  }
  const res = await httpsPost("https://api.minimaxi.chat/v1/video_generation", body, {
    Authorization: "Bearer " + apiKey,
  });
  if (res.status !== 200)
    return { ok: false, error: "MiniMax error " + res.status + ": " + JSON.stringify(res.body).substring(0, 200) };
  const taskIdResp = res.body?.task_id || res.body?.id;
  if (!taskIdResp) return { ok: false, error: "No task id from MiniMax" };

  const result = await poll(
    "https://api.minimaxi.chat/v1/query/video_generation?task_id=" + taskIdResp,
    { Authorization: "Bearer " + apiKey },
    (r) => r.body?.status === "Success" || r.body?.status === "Fail",
    5000,
    180000,
  );
  if (!result) return { ok: false, error: "Video generation timed out after 3 minutes" };
  if (result.body?.status === "Fail") return { ok: false, error: result.body?.message || "Generation failed" };
  const videoUrl = result.body?.file_id
    ? "https://api.minimaxi.chat/v1/files/retrieve?file_id=" + result.body.file_id
    : result.body?.download_url;
  return { ok: true, provider: "minimax", url: videoUrl };
}

// ── Replicate ─────────────────────────────────────────────────────────────────
async function generateReplicate({ apiKey, prompt, duration }) {
  const res = await httpsPost(
    "https://api.replicate.com/v1/predictions",
    {
      version: "anotherjesse/zeroscope-v2-xl:9f747673945c62801b13b84701c783929c0ee784e4748ec062204894dda1a351",
      input: { prompt, num_frames: Math.min(24, (duration || 4) * 6) },
    },
    { Authorization: "Token " + apiKey },
  );
  if (res.status !== 201)
    return { ok: false, error: "Replicate error " + res.status + ": " + JSON.stringify(res.body) };
  const predId = res.body?.id;
  if (!predId) return { ok: false, error: "No prediction id from Replicate" };

  const result = await poll(
    "https://api.replicate.com/v1/predictions/" + predId,
    { Authorization: "Token " + apiKey },
    (r) => r.body?.status === "succeeded" || r.body?.status === "failed",
    5000,
    180000,
  );
  if (!result) return { ok: false, error: "Replicate timed out" };
  if (result.body?.status === "failed") return { ok: false, error: result.body?.error || "Failed" };
  return { ok: true, provider: "replicate", url: result.body?.output?.[0] || result.body?.output };
}

// ── fal.ai (Kling, Wan, Hunyuan, MiniMax via fal) ────────────────────────────
async function generateFal({ apiKey, model, prompt, duration, imageUrl }) {
  // Image-to-video: use Kling I2V model when imageUrl is provided
  let m;
  if (imageUrl) {
    m = validateModel("fal", model, "fal-ai/kling-video/v1.6/standard/image-to-video");
    // If validateModel returned a T2V model (not I2V), force the I2V endpoint
    if (!m.includes("image-to-video")) {
      m = "fal-ai/kling-video/v1.6/standard/image-to-video";
    }
  } else {
    m = validateModel("fal", model, "fal-ai/kling-video/v1.6/standard/text-to-video");
  }
  // PHANTOM MODEL GUARD (2026-08-15): fal.ai has NO "v2.1/standard/text-to-video"
  // endpoint (Kling 2.1 standard tier is image-to-video only; T2V lives at
  // v2.1/master or v2.1/pro). Submitting to the phantom path returns 200
  // IN_QUEUE but the job instantly fails with "Path /v2.1/standard/text-to-video
  // not found". Remap any phantom path to the proven-working v1.6 standard T2V.
  const PHANTOM_FAL_MODELS = {
    "fal-ai/kling-video/v2.1/standard/text-to-video": "fal-ai/kling-video/v1.6/standard/text-to-video",
  };
  if (PHANTOM_FAL_MODELS[m]) {
    console.log("[video-gen] Remapping phantom fal model " + m + " -> " + PHANTOM_FAL_MODELS[m]);
    m = PHANTOM_FAL_MODELS[m];
  }
  const body = { prompt, duration: String(duration || 5) };
  if (imageUrl) {
    // fal.ai requires a public URL or base64 data URI — local file paths will be rejected
    if (imageUrl.startsWith("http") || imageUrl.startsWith("data:")) {
      body.image_url = imageUrl;
    } else {
      // Convert local file to base64 data URI
      const dataURI = localImageToDataURI(imageUrl);
      if (!dataURI) return { ok: false, error: "Could not read local image file: " + imageUrl };
      body.image_url = dataURI;
    }
  }

  const submitRes = await httpsPost("https://queue.fal.run/" + m, body, { Authorization: "Key " + apiKey });
  if (submitRes.status !== 200) {
    return {
      ok: false,
      error: "fal.ai submit error " + submitRes.status + ": " + JSON.stringify(submitRes.body).substring(0, 200),
    };
  }
  const requestId = submitRes.body?.request_id;
  if (!requestId) return { ok: false, error: "No request_id from fal.ai" };

  // CRITICAL FIX (2026-08-14): Use fal's OWN status_url from the submit
  // response. Constructing "queue.fal.run/<model-path>/requests/<id>/status"
  // fails with 405 for nested model paths (e.g. kling-video/v1.6/standard/
  // image-to-video) because the status endpoint lives at the SHORT base path
  // (fal-ai/kling-video/requests/<id>/status). Polling the wrong URL returns
  // 405 forever -> false "timed out after 5 minutes" even though the video
  // generated successfully. Fall back to the base-path pattern if absent.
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
  if (!result) return { ok: false, error: "fal.ai video timed out after 5 minutes" };
  if (result.body?.status === "FAILED") return { ok: false, error: result.body?.error || "fal.ai generation failed" };

  const finalRes = await httpsGet(_responseUrl, {
    Authorization: "Key " + apiKey,
  });
  const url = finalRes.body?.video?.url || finalRes.body?.output?.video?.url || finalRes.body?.video_url;
  if (!url)
    return { ok: false, error: "No video URL in fal.ai result: " + JSON.stringify(finalRes.body).substring(0, 200) };
  return { ok: true, url, provider: "fal", model: m };
}

// ── Runway Gen-4 ──────────────────────────────────────────────────────────────
async function generateRunway({ apiKey, prompt, duration, model }) {
  const m = validateModel("runway", model, "gen4_5");
  const seconds = Math.min(duration || 5, 10);

  const res = await httpsPost(
    "https://api.dev.runwayml.com/v1/text_to_video",
    { promptText: prompt, model: m, ratio: "1280:720", duration: seconds },
    { Authorization: "Bearer " + apiKey, "X-Runway-Version": "2024-11-06" },
  );
  if (res.status !== 200 && res.status !== 201) {
    return { ok: false, error: "Runway error " + res.status + ": " + JSON.stringify(res.body).substring(0, 200) };
  }
  const taskId = res.body?.id;
  if (!taskId) return { ok: false, error: "No task id from Runway: " + JSON.stringify(res.body).substring(0, 100) };

  const result = await poll(
    "https://api.dev.runwayml.com/v1/tasks/" + taskId,
    { Authorization: "Bearer " + apiKey, "X-Runway-Version": "2024-11-06" },
    (r) => r.body?.status === "SUCCEEDED" || r.body?.status === "FAILED",
    8000,
    300000,
  );
  if (!result) return { ok: false, error: "Runway timed out after 5 minutes" };
  if (result.body?.status === "FAILED") return { ok: false, error: result.body?.error || "Runway failed" };
  const videoUrl = result.body?.output?.[0] || result.body?.artifacts?.[0]?.url;
  if (!videoUrl) return { ok: false, error: "No video URL from Runway" };
  return { ok: true, url: videoUrl, provider: "runway", model: m };
}

// ── Google Veo ────────────────────────────────────────────────────────────────
async function generateGoogle({ apiKey, model, prompt, duration }) {
  const m = validateModel("google", model, "veo-3.1-generate-preview");
  const seconds = Math.min(duration || 5, 10);

  const res = await httpsPost(
    "https://generativelanguage.googleapis.com/v1beta/models/" + m + ":predictLongRunning?key=" + apiKey,
    { instances: [{ prompt }], parameters: { durationSeconds: String(seconds), aspectRatio: "16:9" } },
    {},
  );
  if (res.status !== 200) {
    return { ok: false, error: "Google Veo error " + res.status + ": " + JSON.stringify(res.body).substring(0, 200) };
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
  if (!result) return { ok: false, error: "Google Veo timed out after 5 minutes" };
  if (result.body?.error) return { ok: false, error: result.body.error.message || "Google Veo failed" };

  const sample = result.body?.response?.generateVideoResponse?.generatedSamples?.[0];
  const videoUri = sample?.video?.uri;
  if (!videoUri) return { ok: false, error: "No video URI from Google Veo" };
  return { ok: true, url: videoUri + "&key=" + apiKey, provider: "google", model: m };
}

// ── OpenAI Sora ───────────────────────────────────────────────────────────────
async function generateOpenAI({ apiKey, model, prompt, duration, imageUrl }) {
  const m = validateModel("openai", model, "sora-2");
  const seconds = Math.min(duration || 5, 20);

  // OpenAI Sora 2 API: seconds must be 4, 8, or 12 - snap to nearest allowed
  const allowed = [4, 8, 12];
  const secs = allowed.reduce((a, b) => (Math.abs(b - seconds) < Math.abs(a - seconds) ? b : a), allowed[0]);
  const body = { model: m, prompt, seconds: secs, size: "480p" };

  // Image-to-video: upload image first, then reference it
  if (imageUrl) {
    try {
      // Read image and upload as asset
      let imageBuffer, imageFormat;
      if (imageUrl.startsWith("http")) {
        // Remote URL — fetch it
        const fetch = require("https");
        imageBuffer = await new Promise((resolve, reject) => {
          fetch
            .get(imageUrl, (res) => {
              const chunks = [];
              res.on("data", (c) => chunks.push(c));
              res.on("end", () => resolve(Buffer.concat(chunks)));
            })
            .on("error", reject);
        });
        imageFormat = imageUrl.match(/\.(\w+)$/)?.[1] || "png";
      } else {
        // Local file
        imageBuffer = fs.readFileSync(imageUrl);
        imageFormat = imageUrl.match(/\.(\w+)$/)?.[1] || "png";
      }

      // Upload to OpenAI as a file
      const FormData = require("form-data");
      const form = new FormData();
      form.append("purpose", "vision");
      form.append("file", imageBuffer, { filename: "input." + imageFormat });

      const uploadRes = await new Promise((resolve, reject) => {
        form.submit(
          {
            host: "api.openai.com",
            path: "/v1/files",
            protocol: "https:",
            headers: { Authorization: "Bearer " + apiKey },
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

      if (uploadRes.id) {
        body.input_reference = uploadRes.id;
      } else {
        // Fallback: use image URL directly if it's a public URL
        if (imageUrl.startsWith("http")) {
          body.input_reference = imageUrl;
        }
      }
    } catch (e) {
      // If upload fails, proceed without image (text-to-video)
      console.error("[video-gen] Image upload failed, falling back to text-to-video:", e.message);
    }
  }

  const res = await httpsPost("https://api.openai.com/v1/videos", body, { Authorization: "Bearer " + apiKey });
  if (res.status !== 200 && res.status !== 202) {
    return { ok: false, error: "OpenAI Sora error " + res.status + ": " + JSON.stringify(res.body).substring(0, 200) };
  }

  const directUrls = res.body?.data;
  if (Array.isArray(directUrls) && directUrls.length > 0) {
    return { ok: true, url: directUrls[0]?.url, provider: "openai", model: m };
  }

  const jobId = res.body?.id;
  if (!jobId) return { ok: false, error: "No job id from Sora: " + JSON.stringify(res.body).substring(0, 100) };

  const result = await poll(
    "https://api.openai.com/v1/videos/" + jobId,
    { Authorization: "Bearer " + apiKey },
    (r) => r.body?.status === "completed" || r.body?.status === "failed",
    10000,
    300000,
  );
  if (!result) return { ok: false, error: "OpenAI Sora timed out after 5 minutes" };
  if (result.body?.status === "failed") return { ok: false, error: result.body?.error?.message || "Sora failed" };

  const url = result.body?.data?.[0]?.url || result.body?.url;
  if (!url) return { ok: false, error: "No video URL from Sora" };
  return { ok: true, url, provider: "openai", model: m };
}

// ── Public API ────────────────────────────────────────────────────────────────
async function runTool(toolName, args) {
  if (toolName === "video_edit") return editVideo(args || {});
  if (toolName !== "video_generate") return { ok: false, error: "Unknown video tool: " + toolName };
  const { provider, apiKey, model, prompt, duration, style, imageUrl } = args || {};
  if (!apiKey) return { ok: false, error: "No API key provided for video generation" };
  if (!prompt) return { ok: false, error: "No prompt provided for video generation" };

  switch ((provider || "minimax").toLowerCase()) {
    case "minimax":
    case "hailuo":
      return generateMiniMax({ apiKey, prompt, duration, style, imageUrl });
    case "replicate":
      if (imageUrl)
        return {
          ok: false,
          error:
            "Replicate (Zeroscope) only supports text-to-video, not photo-to-video. Choose MiniMax (Hailuo), fal.ai (Kling), or OpenAI Sora for photo-to-video.",
        };
      return generateReplicate({ apiKey, prompt, duration });
    case "fal":
    case "kling":
    case "wan":
    case "hunyuan":
      return generateFal({ apiKey, model, prompt, duration, imageUrl });
    case "runway":
      if (imageUrl)
        return {
          ok: false,
          error:
            "Runway is configured for text-to-video only in this build. Choose MiniMax (Hailuo), fal.ai (Kling), or OpenAI Sora for photo-to-video.",
        };
      return generateRunway({ apiKey, model, prompt, duration });
    case "google":
    case "veo":
      if (imageUrl)
        return {
          ok: false,
          error:
            "Google Veo only supports text-to-video in this build — it cannot animate a photo. Choose MiniMax (Hailuo), fal.ai (Kling), or OpenAI Sora for photo-to-video.",
        };
      return generateGoogle({ apiKey, model, prompt, duration });
    case "openai":
    case "sora":
      return generateOpenAI({ apiKey, model, prompt, duration, imageUrl });
    default:
      return {
        ok: false,
        error:
          "Unsupported video provider: " + provider + ". Supported: minimax, fal, runway, google, openai, replicate",
      };
  }
}

// ── Video Editing (V2V) ──────────────────────────────────────────────────────
// AME C578: editVideo (V2V) moved byte-verbatim to ./video-edit-family.js.
// ctx = the five hoisted host function declarations it used (httpsPost,
// httpsGet, poll, validateModel, generateFal) — passed explicitly, no closure
// capture of host module scope.
const { applyVideoEditFamily } = require("./video-edit-family");
const { editVideo } = applyVideoEditFamily({ httpsPost, httpsGet, poll, validateModel, generateFal });

// [LaneB 2026-11-09] test seams for pin tests (additive, no behaviour change).
module.exports = { runTool, __laneBHttpsPost: httpsPost, __laneBHttpsGet: httpsGet, __laneBLocalImageToDataURI: localImageToDataURI, __laneBCounters: laneBCounters };
