"use strict";
/**
 * provider-endpoint.js — one place that decides WHERE a provider's key may be sent, and WHICH model a key probe uses.
 *
 * Bug (Boss, 2026-11-18): pasting a valid Z.AI GLM key into Settings → API Keys showed
 *   "❌ Incorrect API key provided: 99b58d13…wZwt. You can find your API key at https://platform.openai.com/…"
 * The key was fine. Two silent fallbacks produced that:
 *   1. `validate-api-key` had a hardcoded model table with no entry for zai-coding/zhipu, so the probe model fell back
 *      to MiniMax's id;
 *   2. `api-request.js` resolved an unknown provider to `endpointMap.openai`, so a GLM key was actually POSTed to
 *      api.openai.com and OpenAI's 401 text was echoed back as if it were our verdict.
 * (2) is the serious one: it transmits a user's credential to a third party that has nothing to do with it.
 *
 * Rule now: an unknown provider is an ERROR, never an OpenAI request.
 */

const OPENAI_CHAT = "https://api.openai.com/v1/chat/completions";

// Providers whose chat endpoint is a fixed URL. Anything not here must be resolvable through the model registry
// (baseUrl) or it is refused.
const FIXED_ENDPOINTS = {
  openai: OPENAI_CHAT,
  "x-ai": "https://api.x.ai/v1/chat/completions",
  anthropic: "https://api.anthropic.com/v1/messages",
  google: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
  qwen: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions",
  ollama: "http://localhost:11434/v1/chat/completions",
  lmstudio: "http://localhost:1234/v1/chat/completions",
  groq: "https://api.groq.com/openai/v1/chat/completions",
  deepseek: "https://api.deepseek.com/v1/chat/completions",
  "zai-coding": "https://api.z.ai/api/coding/paas/v4/chat/completions",
  zhipu: "https://api.z.ai/api/paas/v4/chat/completions",
  minimax: "https://api.minimax.io/v1/chat/completions",
  openrouter: "https://openrouter.ai/api/v1/chat/completions",
  mistral: "https://api.mistral.ai/v1/chat/completions",
  cohere: "https://api.cohere.ai/compatibility/v1/chat/completions",
  stepfun: "https://api.stepfun.com/step_plan/v1/chat/completions",
};

function _registry() {
  try {
    return require("./registry-loader");
  } catch {
    return null;
  }
}

/** Normalise a provider label the way the registry does (lowercase, spaces/underscores → dashes). */
function normalizeProvider(provider) {
  if (!provider) return "";
  return String(provider)
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
}

/**
 * Where may this provider's key be sent?
 * @returns {string} chat-completions URL
 * @throws when the provider is unknown — never silently falls back to OpenAI.
 */
function resolveChatEndpoint(provider) {
  const p = normalizeProvider(provider);
  if (!p) throw new Error("provider-endpoint: no provider given — refusing to send a key anywhere");
  if (FIXED_ENDPOINTS[p]) return FIXED_ENDPOINTS[p];

  const rl = _registry();
  const info = rl && typeof rl.getProviderInfo === "function" ? rl.getProviderInfo(p) : null;
  if (info && info.baseUrl) {
    const base = String(info.baseUrl).replace(/\/+$/, "");
    return `${base}/chat/completions`;
  }
  throw new Error(
    `provider-endpoint: unknown provider "${provider}" — not sending the API key anywhere. ` +
      `Add it to FIXED_ENDPOINTS or to the model registry.`,
  );
}

/**
 * Which model id should a "does this key work?" probe use for this provider?
 * @returns {string|null} null when the provider is unknown
 */
function validationModelFor(provider) {
  const p = normalizeProvider(provider);
  if (!p) return null;
  // Preferred: the registry's first model for that provider — that is the id the provider itself declares as usable.
  const rl = _registry();
  if (rl && typeof rl.getModelsByProvider === "function") {
    try {
      const models = rl.getModelsByProvider(p) || [];
      if (models.length && models[0].modelId) return models[0].modelId;
    } catch (_e) {
      // registry probe failed — fall through to the fixed table (bounded: warn once)
      if (!validationModelFor._warned) {
        validationModelFor._warned = true;
        console.warn("[provider-endpoint] registry probe failed (" + ((_e && _e.message) || _e) + ") — falling back to fixed table");
      }
    }
  }
  const fixed = {
    minimax: "MiniMax-M2.5",
    openai: "gpt-4o-mini",
    anthropic: "claude-3-haiku-20240307",
    google: "gemini-2.0-flash",
    "x-ai": "grok-3-mini",
    groq: "llama-3.1-8b-instant",
    deepseek: "deepseek-chat",
    openrouter: "openai/gpt-4o-mini",
    mistral: "mistral-small-latest",
    cohere: "command-r",
    "zai-coding": "glm-5.3",
    zhipu: "glm-5.3",
  };
  return fixed[p] || null;
}

module.exports = { resolveChatEndpoint, validationModelFor, normalizeProvider, FIXED_ENDPOINTS };
