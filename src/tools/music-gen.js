/**
 * music-gen.js — YOY Music Generation Tool
 * Supports: ElevenLabs (Sound Effects), Suno (via Replicate), MiniMax Music,
 *           fal.ai (stable-audio, MusicGen), Google Gemini (Lyria 3)
 *
 * CRITICAL FIX (2026-08-07): Each provider method now validates the model
 * parameter — if it doesn't belong to this provider, uses its own default.
 */

const https = require("https");

// [LaneB 2026-11-09] provider response that isn't JSON (gateway HTML error
// page, truncated body) used to fall to the raw-body fallback SILENTLY —
// provider-side incidents were invisible on the money path. Count + warn once
// per process; the raw-body fail-open contract is UNCHANGED (callers still
// receive { status, body: <raw> }).
const laneBCounters = { nonJsonProviderBody: 0 };
function warnNonJsonProviderBody(e, url) {
  laneBCounters.nonJsonProviderBody++;
  if (!globalThis.__yoyMusicGenNonJsonWarned) {
    globalThis.__yoyMusicGenNonJsonWarned = true;
    console.warn("[MusicGen] ⚠️ provider returned non-JSON body — falling back to raw body:", url, "—", (e && e.message) || e);
  }
}

// [debt] Single owner for the response contract both helpers below depend on:
// buffer the whole body, JSON.parse it, and on a non-JSON body fall back to the
// RAW string (counting + warning once) so the fail-open contract is unchanged.
// httpsPost and httpsGet each carried a byte-identical copy of this mechanism,
// so a change to the fallback had to be made twice and could drift.
function _settleJsonBody(res, url, resolve) {
  let raw = "";
  res.on("data", (d) => { raw += d; });
  res.on("end", () => {
    try { resolve({ status: res.statusCode, body: JSON.parse(raw) }); }
    catch (e) { warnNonJsonProviderBody(e, url); resolve({ status: res.statusCode, body: raw }); }
  });
}

// Model validation — prevent cross-provider contamination
const MUSIC_PROVIDER_MODELS = {
  google: ["lyria-3.5", "lyria-3", "lyria-2"],
  fal: ["fal-ai/stable-audio", "fal-ai/musicgen"],
};

function validateMusicModel(provider, model, fallback) {
  if (!model) return fallback;
  const known = MUSIC_PROVIDER_MODELS[provider];
  if (!known) return fallback;
  const lower = model.toLowerCase();
  if (known.some((k) => lower.includes(k))) return model;
  return fallback;
}

// [debt] One owner for the HTTPS-JSON call shape. httpsPost and httpsGet were the
// same mechanism written twice — URL split, fixed port 443, timeout→destroy,
// error→reject, body→_settleJsonBody — differing only in verb, headers, payload
// and window. The two timeout messages stay byte-identical to the originals, and
// the POST path still JSON.stringify()s unconditionally so a bad body fails the
// same way it always did.
function _httpsJson(url, { method = "GET", headers = {}, body = null, timeoutMs = 15000, label }) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const data = method === "POST" ? JSON.stringify(body) : null;
    const opts = {
      hostname: parsed.hostname,
      port: 443,
      path: parsed.pathname + parsed.search,
      method,
      headers: data === null
        ? { ...headers }
        : { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data), ...headers },
    };
    const req = https.request(opts, (res) => _settleJsonBody(res, url, resolve));
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`${label} timed out after ${timeoutMs}ms`)));
    req.on("error", reject);
    if (data !== null) req.write(data);
    req.end();
  });
}

function httpsPost(url, body, headers) {
  return _httpsJson(url, { method: "POST", body, headers, timeoutMs: 30000, label: "HTTPS POST" });
}

function httpsGet(url, headers) {
  return _httpsJson(url, { method: "GET", headers, timeoutMs: 15000, label: "HTTPS GET" });
}

async function poll(url, headers, condition, intervalMs, maxMs) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    await new Promise((r) => setTimeout(r, intervalMs));
    const r = await httpsGet(url, headers);
    if (r.status === 200 && condition(r)) return r;
  }
  return null;
}

// ── ElevenLabs Sound Effects ──────────────────────────────────────────────────
async function generateElevenLabs({ apiKey, prompt, duration }) {
  const res = await httpsPost(
    "https://api.elevenlabs.io/v1/sound-generation",
    { text: prompt, duration_seconds: Math.min(duration || 5, 22) },
    { "xi-api-key": apiKey },
  );
  if (res.status !== 200) return { ok: false, error: "ElevenLabs error " + res.status };
  const audioB64 = res.body?.audio;
  if (!audioB64) return { ok: false, error: "No audio in ElevenLabs response" };
  return { ok: true, url: "data:audio/mpeg;base64," + audioB64, provider: "elevenlabs" };
}

// ── Replicate (MusicGen / Suno) ───────────────────────────────────────────────
async function generateReplicate({ apiKey, prompt, style }) {
  const res = await httpsPost(
    "https://api.replicate.com/v1/predictions",
    { version: "meta/musicgen:b05b1dff1a8c67dc11aeb7e421970a7296081ea9b9e95c9b32117ee9255e9c91",
      input: { prompt, model_version: "stereo-large", duration: 8 } },
    { Authorization: "Token " + apiKey },
  );
  if (res.status !== 201) return { ok: false, error: "Replicate error " + res.status };
  const predId = res.body?.id;
  if (!predId) return { ok: false, error: "No prediction id" };

  const result = await poll(
    "https://api.replicate.com/v1/predictions/" + predId,
    { Authorization: "Token " + apiKey },
    (r) => r.body?.status === "succeeded" || r.body?.status === "failed",
    5000, 120000,
  );
  if (!result) return { ok: false, error: "Replicate timed out" };
  if (result.body?.status === "failed") return { ok: false, error: "Music generation failed" };
  return { ok: true, url: Array.isArray(result.body?.output) ? result.body.output[0] : result.body?.output, provider: "replicate" };
}

// ── MiniMax Music ─────────────────────────────────────────────────────────────
async function generateMiniMaxMusic({ apiKey, prompt, style }) {
  const res = await httpsPost(
    "https://api.minimaxi.chat/v1/music_generation",
    { model: "music-01", prompt, lyrics: prompt, style: style || "pop" },
    { Authorization: "Bearer " + apiKey },
  );
  if (res.status !== 200) return { ok: false, error: "MiniMax music error " + res.status };
  const taskId = res.body?.task_id || res.body?.id;
  if (!taskId) return { ok: false, error: "No task id from MiniMax" };

  const result = await poll(
    "https://api.minimaxi.chat/v1/query/music_generation?task_id=" + taskId,
    { Authorization: "Bearer " + apiKey },
    (r) => r.body?.status === "Success" || r.body?.status === "Fail",
    5000, 120000,
  );
  if (!result) return { ok: false, error: "MiniMax music gen timed out" };
  if (result.body?.status === "Fail") return { ok: false, error: result.body?.message || "Failed" };
  return { ok: true, provider: "minimax", url: result.body?.download_url || result.body?.audio_url };
}

// ── fal.ai (stable-audio, MusicGen) ───────────────────────────────────────────
async function generateFal({ apiKey, model, prompt, duration }) {
  const m = validateMusicModel("fal", model, "fal-ai/stable-audio");
  const body = { prompt, seconds_total: Math.min(duration || 30, 47) };
  const res = await httpsPost("https://fal.run/" + m, body, { Authorization: "Key " + apiKey });
  if (res.status !== 200) return { ok: false, error: "fal.ai error " + res.status + ": " + JSON.stringify(res.body) };
  const url = res.body?.audio_file?.url || res.body?.audio?.url;
  if (!url) return { ok: false, error: "No audio URL in fal.ai response" };
  return { ok: true, url, provider: "fal" };
}

// ── Google Gemini (Lyria 3 direct — same key as Gemini chat) ──────────────────
async function generateGoogle({ apiKey, model, prompt }) {
  // CRITICAL FIX: Validate model belongs to Google Lyria — don't accept dall-e-3 etc.
  const m = validateMusicModel("google", model, "lyria-3.5-clip-preview");
  const body = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: { responseModalities: ["AUDIO"] },
  };
  const res = await httpsPost(
    "https://generativelanguage.googleapis.com/v1beta/models/" + m + ":generateContent?key=" + apiKey,
    body, {},
  );
  if (res.status !== 200) return { ok: false, error: "Google Lyria error " + res.status + ": " + JSON.stringify(res.body) };

  const parts = res.body?.candidates?.[0]?.content?.parts || [];
  for (const part of parts) {
    if (part.inlineData?.mimeType?.startsWith("audio")) {
      return { ok: true, url: "data:" + part.inlineData.mimeType + ";base64," + part.inlineData.data, provider: "google" };
    }
  }
  return { ok: false, error: "No audio in Google Lyria response" };
}

// ── Public API ────────────────────────────────────────────────────────────────
async function runTool(toolName, args) {
  if (toolName !== "music_generate") return { ok: false, error: "Unknown music tool: " + toolName };
  const { provider, apiKey, model, prompt, duration, style } = args || {};
  if (!apiKey) return { ok: false, error: "No API key provided for music generation" };
  if (!prompt) return { ok: false, error: "No prompt for music generation" };

  switch ((provider || "elevenlabs").toLowerCase()) {
    case "elevenlabs":
      return generateElevenLabs({ apiKey, prompt, duration });
    case "replicate":
    case "musicgen":
      return generateReplicate({ apiKey, prompt, style });
    case "minimax":
      return generateMiniMaxMusic({ apiKey, prompt, style });
    case "fal":
    case "fal.ai":
      return generateFal({ apiKey, model, prompt, duration });
    case "google":
    case "gemini":
      return generateGoogle({ apiKey, model, prompt });
    default:
      return { ok: false, error: "Unsupported music provider: " + provider + ". Supported: elevenlabs, fal, google, replicate, minimax" };
  }
}

// [LaneB 2026-11-09] test seams for pin tests (additive, no behaviour change).
module.exports = { runTool, __laneBHttpsPost: httpsPost, __laneBHttpsGet: httpsGet, __laneBCounters: laneBCounters };
