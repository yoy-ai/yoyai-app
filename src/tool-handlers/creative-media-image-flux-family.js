// creative-media-image-flux-family.js — open-platform image adapters (Together, fal.ai, Replicate)
// Extracted verbatim from creative-media-image-providers.js (AME C627).
// All three platforms host FLUX-family models; user-keyed services, no module-scope deps.

// --- model tables: one owner each, static data (never rebuilt per call) ---
const TOGETHER_IMAGE_MODELS = {
  "flux-1-schnell": "black-forest-labs/FLUX.1-schnell-Free",
  "flux-1-pro": "black-forest-labs/FLUX.1-pro",
  "flux-dev": "black-forest-labs/FLUX.1-dev",
};

const FAL_IMAGE_MODELS = {
  "flux-pro": "fal-ai/flux-pro",
  "flux-dev": "fal-ai/flux/dev",
  "flux-schnell": "fal-ai/flux/schnell",
  "nana-banana": "fal-ai/flux-lora",
  "flux-realism": "fal-ai/flux-realism",
  "recraft-v3": "fal-ai/recraft-v3",
  "luma-photon": "fal-ai/luma-photon",
  seedream: "fal-ai/seedream",
  "qwen-image": "fal-ai/qwen-image",
  "sd3.5-large": "fal-ai/stable-diffusion-3.5-large",
  "stable-image-ultra": "fal-ai/stable-image/ultra",
  "gpt-image-2": "fal-ai/gpt-image-2",
  "gpt-image-1.5": "fal-ai/gpt-image-1.5",
  "gpt-image-1": "fal-ai/gpt-image-1",
  "seedream-4": "fal-ai/seedream-4",
};

const REPLICATE_IMAGE_MODELS = {
  "flux-pro": "black-forest-labs/flux-pro",
  "flux-schnell": "black-forest-labs/flux-schnell",
};

const TOGETHER_LABEL = "Together AI (FLUX)";

// --- mechanisms: ONE owner each, shared by all three adapters ---

// POST JSON and parse the body. Caller owns URL, auth scheme, body and timeout.
async function fluxPostJson(url, { auth, body, timeoutMs }) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: auth },
    body: JSON.stringify(body),
  });
  return { response, data: await response.json() };
}

// Failure envelope. `detail` is the provider-specific message field, resolved by the
// caller so this owner stays free of provider knowledge.
const fluxFailure = (response, detail, label) => ({
  success: false,
  error: detail || `${label} error: ${response.status}`,
});

const fluxNoImage = (label) => ({
  success: false,
  error: `No image in ${label} response`,
});

// Success envelope. filePath is only emitted when the adapter tracks one, so each
// platform keeps its exact result shape.
const fluxImageResult = ({ imageUrl, label, filePath, maxLen }) => {
  const shown = maxLen ? imageUrl.substring(0, maxLen) : imageUrl;
  const result = { success: true, imageUrl };
  if (filePath !== undefined) result.filePath = filePath;
  result.message = `![Generated Image](${shown})\n\nImage generated with ${label}!`;
  return result;
};

// Cache a remote image locally; the caller keeps the resolved url + filePath pair.
async function localizeRemoteImage(instance, imageUrl) {
  const cached = await instance._cacheRemoteImageLocally(imageUrl);
  return cached ? { url: cached.dataUri, filePath: cached.filePath } : { url: imageUrl, filePath: null };
}

// Replicate is async — poll its prediction until it resolves or the 60s budget ends.
async function pollReplicate(apiKey, predId, label) {
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const poll = await fetch(`https://api.replicate.com/v1/predictions/${predId}`, {
      signal: AbortSignal.timeout(300000),
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const status = await poll.json();
    if (status.status === "succeeded") {
      const imageUrl = Array.isArray(status.output) ? status.output[0] : status.output;
      return fluxImageResult({ imageUrl, label });
    }
    if (status.status === "failed") return { success: false, error: status.error || "Replicate prediction failed" };
  }
  return { success: false, error: "Replicate generation timed out (60s)" };
}

function applyCreativeImageFluxFamily(ToolExecutor) {
  // --- Together AI (FLUX - free tier available!) ---
  ToolExecutor.prototype._imgGenTogether = async function (apiKey, model, prompt, size) {
    const { response, data } = await fluxPostJson("https://api.together.xyz/v1/images/generations", {
      auth: `Bearer ${apiKey}`,
      timeoutMs: 120000,
      body: {
        model: TOGETHER_IMAGE_MODELS[model] || "black-forest-labs/FLUX.1-schnell-Free",
        prompt,
        n: 1,
        width: 1024,
        height: 1024,
      },
    });
    if (!response.ok) return fluxFailure(response, data.error?.message, "Together API");
    const imageUrl = data.data?.[0]?.url || data.data?.[0]?.b64_json;
    if (!imageUrl) return fluxNoImage("Together");
    if (!imageUrl.startsWith("http"))
      return fluxImageResult({
        imageUrl: `data:image/png;base64,${imageUrl}`,
        label: TOGETHER_LABEL,
        filePath: null,
        maxLen: 80,
      });
    const { url, filePath } = await localizeRemoteImage(this, imageUrl);
    return fluxImageResult({ imageUrl: url, label: TOGETHER_LABEL, filePath, maxLen: 80 });
  };

  // --- fal.ai (FLUX, Nana Banana) ---
  ToolExecutor.prototype._imgGenFal = async (apiKey, model, prompt, size) => {
    // Accept full fal paths directly (e.g. "fal-ai/flux/dev") — pass through as-is
    const m = model?.startsWith("fal-ai/") ? model : FAL_IMAGE_MODELS[model] || "fal-ai/flux/schnell";
    const { response, data } = await fluxPostJson(`https://fal.run/${m}`, {
      auth: `Key ${apiKey}`,
      timeoutMs: 300000,
      body: { prompt, image_size: "landscape_16_9", num_images: 1 },
    });
    if (!response.ok) return fluxFailure(response, data.detail, "fal.ai");
    const imageUrl = data.images?.[0]?.url;
    if (!imageUrl) return fluxNoImage("fal.ai");
    return fluxImageResult({ imageUrl, label: `fal.ai ${model}` });
  };

  // --- Replicate (FLUX, SDXL) ---
  ToolExecutor.prototype._imgGenReplicate = async (apiKey, model, prompt, size) => {
    const { response, data } = await fluxPostJson("https://api.replicate.com/v1/predictions", {
      auth: `Bearer ${apiKey}`,
      timeoutMs: 300000,
      body: { model: REPLICATE_IMAGE_MODELS[model] || "black-forest-labs/flux-schnell", input: { prompt } },
    });
    if (!response.ok) return fluxFailure(response, data.detail, "Replicate");
    return pollReplicate(apiKey, data.id, `Replicate ${model}`);
  };
}

module.exports = { applyCreativeImageFluxFamily };
