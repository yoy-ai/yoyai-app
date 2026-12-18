// api-keys-models.js - model catalog + resolution family (AME Cycle 24 split).
// Extracted byte-verbatim from src/renderer/js/api-keys.js L185-886 @ pin c86d5051.
// Zone: DEFAULT_MODELS + PROVIDER_ALIASES + LOCAL_AI_* + 15 resolution fns
// (resolveProviderKey .. fetchLocalModels incl). Classic script: MUST load
// BEFORE api-keys.js - head riders window.X = X resolve via global lexical scope.
// Lineage pinned in src/tests/unit/r30-api-keys-models-split.test.js.
// Model dropdown - dynamic based on provider
// Default/recommended models shown immediately (no API call needed).
// IMPORTANT (Alex Martin 2026-03-27): Do NOT use date-stamped IDs or -latest suffixes.
// OpenRouter changed their ID format — use exact IDs below or API calls fail silently.
// Live models overlay via RegistryClient IPC (window.YOY.registry.getAllVisible).
// DEFAULT_MODELS — full comprehensive rebuild 2026-03-30 v2
// Source: OpenRouter live API audit (345 models) + provider docs
// Chat/reasoning/coding LLMs only — no image/video/audio generation
// DEFAULT_MODELS — rebuilt 2026-08-23 from audited registry (official provider sites).
// Chat LLMs ONLY — no image/video/audio/TTS/STT specialists, no legacy/deprecated, no duplicates.
const DEFAULT_MODELS = {
  openai: [
    { id: "gpt-6.2-astra", label: "GPT-6.2 Astra (1050K ctx) · $$$$ · flagship" },
    { id: "gpt-6.2-sol", label: "GPT-6.2 Sol (1050K ctx) · $$$" },
    { id: "gpt-6.1-terra", label: "GPT-6.1 Terra (1050K ctx) · $$$" },
    { id: "gpt-6-luna", label: "GPT-6 Luna (400K ctx) · $$" },
    { id: "gpt-6-cyber", label: "GPT-6 Cyber (256K ctx) · $$ · security" },
    { id: "gpt-6-astra", label: "GPT-6 Astra (400K ctx) · $$$" },
    { id: "gpt-6.1-sol", label: "GPT-6.1 Sol (400K ctx) · $$" },
    { id: "gpt-5.4-mini", label: "GPT-5.4 mini (125K ctx) · $ · budget" },
  ],
  anthropic: [
    { id: "claude-fable-5-1", label: "Claude Fable 5.1 (1000K ctx) · $$$$" },
    { id: "claude-opus-4-7", label: "Claude Opus 4.7 (977K ctx) · $$$$" },
    { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6 (977K ctx) · $$$" },
    { id: "claude-haiku-4-5-20251001", label: "Claude Haiku 4.5 (195K ctx) · $$$" },
    { id: "claude-fable-5", label: "Claude Fable 5 (195K ctx) · $$$$" },
    { id: "claude-opus-5", label: "Claude Opus 5 (195K ctx) · $$$$" },
    { id: "claude-sonnet-5", label: "Claude Sonnet 5 (195K ctx) · $$$" },
    { id: "claude-opus-4-8", label: "Claude Opus 4.8 (195K ctx) · $$" },
  ],
  google: [
    { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash (1024K ctx) · $$" },
    { id: "gemini-3.7-flash", label: "Gemini 3.7 Flash (1024K ctx) · $$" },
    { id: "gemini-3.5-flash", label: "Gemini 3.5 Flash" },
    { id: "gemini-3.1-flash-lite", label: "Gemini 3.1 Flash-Lite" },
    { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro (1953K ctx) · $$$" },
    { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash (1024K ctx) · $$" },
    { id: "gemini-3.1-pro-preview", label: "Gemini 3.1 Pro (Preview) (1953K ctx) · $$$" },
    { id: "gemini-2.5-flash-lite", label: "Gemini 2.5 Flash Lite (1024K ctx) · $$" },
    { id: "gemini-3.6-flash", label: "Gemini 3.6 Flash (1024K ctx) · $$$" },
    { id: "gemini-3.5-flash-lite", label: "Gemini 3.5 Flash-Lite (1024K ctx) · $$" },
  ],
  deepseek: [
    { id: "deepseek-flash", label: "DeepSeek V4.1 Flash 1017 (1M ctx · Vision) · $ · official" },
    { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro 0813 (1M ctx) · $ · official" },
  ],
  stepfun: [
    { id: "step-3.7-flash", label: "Step 3.7 Flash (256K ctx · Vision) · $ · newest" },
    { id: "step-3.5-flash", label: "Step 3.5 Flash (256K ctx) · $" },
    { id: "step-3.5-flash-2603", label: "Step 3.5 Flash 2603 (Agent-optimised · 256K ctx) · $" },
    { id: "step-1o-turbo-vision", label: "Step-1o Turbo Vision (32K ctx · Vision) · $$" },
  ],
  "stepfun-plan": [
    { id: "step-3.7-flash", label: "Step 3.7 Flash (256K ctx · Vision) · Step Plan credits" },
    { id: "step-3.5-flash", label: "Step 3.5 Flash (256K ctx) · Step Plan credits" },
    { id: "step-3.5-flash-2603", label: "Step 3.5 Flash 2603 · Step Plan credits" },
  ],
  zai: [
    { id: "glm-5.4", label: "GLM-5.4 (1024K ctx) · $$ · newest" },
    { id: "glm-5.3", label: "GLM-5.3 (1024K ctx) · $$" },
    { id: "glm-5.2", label: "GLM-5.2 (1024K ctx) · $" },
    { id: "glm-5.1", label: "GLM-5.1 (195K ctx) · $" },
    { id: "glm-5", label: "GLM-5 (195K ctx) · $$" },
    { id: "glm-5-turbo", label: "GLM-5-Turbo (195K ctx) · $" },
    { id: "glm-4.7", label: "GLM-4.7 (195K ctx) · $" },
    { id: "glm-4.6", label: "GLM-4.6 (195K ctx) · $" },
    { id: "glm-4.7-flash", label: "GLM-4.7-Flash (195K ctx) · $" },
    { id: "glm-4.5", label: "GLM-4.5 (195K ctx) · $" },
    { id: "glm-4.5-x", label: "GLM-4.5-X (195K ctx) · $$" },
    { id: "glm-4.5-air", label: "GLM-4.5-Air (195K ctx) · $" },
    { id: "glm-4.5-airx", label: "GLM-4.5-AirX (195K ctx) · $$" },
    { id: "glm-4.7-flashx", label: "GLM-4.7-FlashX (195K ctx) · $" },
    { id: "glm-4.5-flash", label: "GLM-4.5-Flash (195K ctx) · free" },
  ],
  xai: [
    { id: "grok-4.5", label: "Grok 4.5 (512K ctx) · $$" },
    { id: "grok-4.6", label: "Grok 4.6 (1000K ctx) · $$" },
  ],
  mistral: [
    { id: "mistral-medium-3-5-26-04", label: "Mistral Medium 3.5" },
    { id: "mistral-small-4-0-26-03", label: "Mistral Small 4" },
  ],
  qwen: [
    { id: "qwen3-235b-a22b", label: "Qwen 3 235B (Flagship) (128K ctx) · $$" },
    { id: "qwen3-max", label: "Qwen 3 Max (Cloud) (256K ctx) · $$" },
    { id: "qwen-3.7-max", label: "Qwen 3.7 Max (250K ctx) · $$" },
    { id: "qwen-3.7-flash", label: "Qwen 3.7 Flash (250K ctx) · $$" },
    { id: "qwen3.8-max", label: "Qwen3.8 Max (1024K ctx) · $$$" },
    { id: "qwen3.5-plus", label: "Qwen3.5 Plus (256K ctx) · $$" },
  ],
  // [2026-09-12] Perplexity sonar removed from main-chat list — web-search only provider; key still powers web search automatically.
  cohere: [
    { id: "command-a-plus-05-2026", label: "Command A+ (05-2026)" },
    { id: "command-a-03-2025", label: "Command A (250K ctx) · $$$" },
  ],
  minimax: [
    { id: "MiniMax-M2.7", label: "MiniMax M2.7 (200K ctx) · $$" },
    { id: "MiniMax-M3", label: "MiniMax M3" },
  ],
  groq: [
    { id: "meta-llama/llama-4-maverick-17b-128e-instruct", label: "Llama 4 Maverick (Groq) (128K ctx) · $$" },
    { id: "openai/gpt-oss-120b", label: "GPT-OSS 120B (Groq) (128K ctx) · $$" },
    { id: "openai/gpt-oss-20b", label: "GPT-OSS 20B (Groq) (128K ctx) · $$" },
    { id: "qwen-qwq-32b", label: "QwQ 32B (Groq) (128K ctx) · $$" },
  ],
  cerebras: [
    { id: "gpt-oss-120b", label: "GPT-OSS 120B (Cerebras) (125K ctx) · $$" },
    { id: "gpt-oss-20b", label: "GPT-OSS 20B (Cerebras) (8K ctx) · $" },
    { id: "qwen-3-235b-a22b-instruct-2507", label: "Qwen 3 235B (Cerebras Preview) (125K ctx) · $$" },
  ],
  openrouter: [{ id: "auto", label: "Auto (Smart Routing) (125K ctx) · $$$" }],
  ollama: [{ id: "llama3.3:70b", label: "Llama 3.3 70B (Local) (125K ctx)" }],
  together: [
    { id: "meta-llama/Llama-3.3-70B-Instruct-Turbo", label: "Llama 3.3 70B Turbo (125K ctx) · $$" },
    { id: "meta-llama/Llama-4-Maverick-17B-128E-Instruct-Turbo", label: "Llama 4 Maverick (Together) (128K ctx) · $$" },
    { id: "meta-llama/Llama-4-Scout-17B-16E-Instruct-Turbo", label: "Llama 4 Scout (Together) (128K ctx) · $$" },
    { id: "Qwen/Qwen3-235B-A22B-Instruct-Turbo", label: "Qwen 3 235B (Together) (128K ctx) · $$" },
    { id: "nvidia/Llama-3.1-Nemotron-70B-Instruct-HF", label: "Nemotron 70B (Together) (128K ctx) · $$" },
  ],
  moonshot: [
    { id: "kimi-k2.7-code", label: "Kimi K2.7 Code" },
    { id: "kimi-k3", label: "Kimi K3 (250K ctx) · $$" },
    { id: "kimi-k2.6", label: "Kimi K2.6 (Open-Weight) (256K ctx) · $$" },
  ],
  yi: [
    { id: "yi-lightning", label: "Yi Lightning (125K ctx) · $$" },
    { id: "yi-large", label: "Yi Large (195K ctx) · $$" },
    { id: "yi-large-turbo", label: "Yi Large Turbo (195K ctx) · $$" },
    { id: "yi-medium", label: "Yi Medium (125K ctx) · $$" },
    { id: "yi-spark", label: "Yi Spark (125K ctx) · $$" },
  ],
  meta: [
    { id: "muse-spark-1.3", label: "Muse Spark 1.3 (1024K ctx) · $$ · NEW Sep 2" },
    { id: "llama-4-scout", label: "Llama 4 Scout (9766K ctx) · $" },
    { id: "llama-4-maverick", label: "Llama 4 Maverick (977K ctx) · $$" },
  ],
  amazon: [
    { id: "amazon-nova-micro", label: "Amazon Nova Micro (293K ctx) · $" },
    { id: "amazon-nova-pro", label: "Amazon Nova Pro (293K ctx) · $$" },
  ],
  doubao: [
    { id: "doubao-seed-2.0", label: "Doubao Seed 2.0 (128K ctx) · $" },
    { id: "doubao-seed-2.0-flash", label: "Doubao Seed 2.0 Flash (128K ctx) · $" },
    { id: "doubao-pro-32k", label: "Doubao Pro 32K (32K ctx) · $" },
    { id: "doubao-pro-128k", label: "Doubao Pro 128K (128K ctx) · $" },
    { id: "doubao-lite-32k", label: "Doubao Lite 32K (32K ctx) · $" },
  ],
  ernie: [
    { id: "ernie-5.1", label: "ERNIE 5.1 (128K ctx) · $" },
    { id: "ernie-4.5-turbo", label: "ERNIE 4.5 Turbo (128K ctx) · $" },
    { id: "ernie-4.5", label: "ERNIE 4.5 (128K ctx) · $" },
    { id: "ernie-speed", label: "ERNIE Speed (Free) (128K ctx) · $" },
  ],
  hunyuan: [
    { id: "hunyuan-turbos-latest", label: "Hunyuan TurboS (128K ctx) · $" },
    { id: "hunyuan-pro", label: "Hunyuan Pro (128K ctx) · $" },
    { id: "hunyuan-standard", label: "Hunyuan Standard (128K ctx) · $" },
    { id: "hunyuan-lite", label: "Hunyuan Lite (128K ctx) · $" },
  ],
  "zai-cn": [
    { id: "glm-5.4", label: "GLM-5.4 (1024K ctx) · $$ · China endpoint" },
    { id: "glm-5.3", label: "GLM-5.3 (1024K ctx) · $$ · China endpoint" },
    { id: "glm-5.2", label: "GLM-5.2 (1024K ctx) · $ · China endpoint" },
    { id: "glm-5.1", label: "GLM-5.1 (195K ctx) · $ · China endpoint" },
    { id: "glm-5", label: "GLM-5 (195K ctx) · $$ · China endpoint" },
    { id: "glm-5-turbo", label: "GLM-5-Turbo (195K ctx) · $ · China endpoint" },
    { id: "glm-4.7", label: "GLM-4.7 (195K ctx) · $ · China endpoint" },
    { id: "glm-4.6", label: "GLM-4.6 (195K ctx) · $ · China endpoint" },
    { id: "glm-4.7-flash", label: "GLM-4.7-Flash (195K ctx) · $ · China endpoint" },
    { id: "glm-4.5", label: "GLM-4.5 (195K ctx) · $ · China endpoint" },
    { id: "glm-4.5-x", label: "GLM-4.5-X (195K ctx) · $$ · China endpoint" },
    { id: "glm-4.5-air", label: "GLM-4.5-Air (195K ctx) · $ · China endpoint" },
    { id: "glm-4.5-airx", label: "GLM-4.5-AirX (195K ctx) · $$ · China endpoint" },
    { id: "glm-4.7-flashx", label: "GLM-4.7-FlashX (195K ctx) · $ · China endpoint" },
    { id: "glm-4.5-flash", label: "GLM-4.5-Flash (195K ctx) · free · China endpoint" },
  ],
  // Coding Plan model list (re-verified 2026-09-16 vs docs.z.ai/devpack/overview):
  // ALL plans support GLM-5.3 + GLM-5.3-Flash; requests for GLM-5.2/5.1
  // auto-route to GLM-5.3, GLM-4.7 auto-routes to GLM-5.3-Flash.
  // Older 4.5-series flash models remain listed (they work on the coding
  // endpoint) but glm-5.3 is now the default best choice.
  "zai-coding": [
    { id: "glm-5.4", label: "GLM-5.4 (1024K ctx) · Coding Plan ✅ newest" },
    { id: "glm-5.3", label: "GLM-5.3 (1024K ctx) · Coding Plan ✅ flagship — best" },
    { id: "glm-5.3-flash", label: "GLM-5.3-Flash (1024K ctx) · Coding Plan ✅ multimodal + fast" },
    { id: "glm-4.7-flash", label: "GLM-4.7-Flash (195K ctx) · Coding Plan ✅ fast + cheap" },
    { id: "glm-4.5-flash", label: "GLM-4.5-Flash (195K ctx) · Coding Plan ✅ cheapest" },
    { id: "glm-4.5-x", label: "GLM-4.5-X (195K ctx) · $$ · Coding Plan" },
    { id: "glm-4.5-air", label: "GLM-4.5-Air (195K ctx) · $ · Coding Plan" },
    { id: "glm-4.5-airx", label: "GLM-4.5-AirX (195K ctx) · $$ · Coding Plan" },
    { id: "glm-4.7-flashx", label: "GLM-4.7-FlashX (195K ctx) · $ · Coding Plan" },
  ],
  "qwen-cn": [
    { id: "qwen3-235b-a22b", label: "Qwen 3 235B (Flagship) (128K ctx) · $$ · China endpoint" },
    { id: "qwen3-max", label: "Qwen 3 Max (Cloud) (256K ctx) · $$ · China endpoint" },
    { id: "qwen-3.7-max", label: "Qwen 3.7 Max (250K ctx) · $$ · China endpoint" },
    { id: "qwen-3.7-flash", label: "Qwen 3.7 Flash (250K ctx) · $$ · China endpoint" },
    { id: "qwen3.8-max", label: "Qwen3.8 Max (1024K ctx) · $$$ · China endpoint" },
    { id: "qwen3.5-plus", label: "Qwen3.5 Plus (256K ctx) · $$ · China endpoint" },
  ],
  "qwen-coding": [
    { id: "qwen3-235b-a22b", label: "Qwen 3 235B (Flagship) (128K ctx) · $$ · Coding Plan" },
    { id: "qwen3-max", label: "Qwen 3 Max (Cloud) (256K ctx) · $$ · Coding Plan" },
    { id: "qwen-3.7-max", label: "Qwen 3.7 Max (250K ctx) · $$ · Coding Plan" },
    { id: "qwen-3.7-flash", label: "Qwen 3.7 Flash (250K ctx) · $$ · Coding Plan" },
    { id: "qwen3.8-max", label: "Qwen3.8 Max (1024K ctx) · $$$ · Coding Plan" },
    { id: "qwen3.5-plus", label: "Qwen3.5 Plus (256K ctx) · $$ · Coding Plan" },
  ],
  "qwen-coding-cn": [
    { id: "qwen3-235b-a22b", label: "Qwen 3 235B (Flagship) (128K ctx) · $$ · Coding Plan CN" },
    { id: "qwen3-max", label: "Qwen 3 Max (Cloud) (256K ctx) · $$ · Coding Plan CN" },
    { id: "qwen-3.7-max", label: "Qwen 3.7 Max (250K ctx) · $$ · Coding Plan CN" },
    { id: "qwen-3.7-flash", label: "Qwen 3.7 Flash (250K ctx) · $$ · Coding Plan CN" },
    { id: "qwen3.8-max", label: "Qwen3.8 Max (1024K ctx) · $$$ · Coding Plan CN" },
    { id: "qwen3.5-plus", label: "Qwen3.5 Plus (256K ctx) · $$ · Coding Plan CN" },
  ],
  "minimax-cn": [
    { id: "MiniMax-M2.7", label: "MiniMax M2.7 (200K ctx) · $$ · China endpoint" },
    { id: "MiniMax-M3", label: "MiniMax M3" },
  ],
  "moonshot-cn": [
    { id: "kimi-k2.7-code", label: "Kimi K2.7 Code" },
    { id: "kimi-k3", label: "Kimi K3 (250K ctx) · $$ · China endpoint" },
    { id: "kimi-k2.6", label: "Kimi K2.6 (Open-Weight) (256K ctx) · $$ · China endpoint" },
  ],
  "deepseek-cn": [
    { id: "deepseek-flash", label: "DeepSeek V4.1 Flash 1017 (1M ctx · Vision) · $ · China endpoint" },
    { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro 0813 (1M ctx) · $ · China endpoint" },
  ],
};

// ── Provider alias map ──────────────────────────────────────────────────
// The provider dropdown (index.html) uses surface values that don't always
// match the registry / DEFAULT_MODELS keys. Map them so model lookups hit.
const PROVIDER_ALIASES = {
  "x-ai": "xai", // dropdown "xAI (Grok)" -> registry key xai
  zhipu: "zai-cn", // dropdown "Zhipu BigModel" -> same open.bigmodel.cn endpoint as zai-cn
};

// Resolve a provider value (from dropdown or saved key) to the canonical
// key used by DEFAULT_MODELS + the model registry. Unknown values pass through.
function resolveProviderKey(provider) {
  if (!provider) return provider;
  return PROVIDER_ALIASES[provider] || provider;
}

// Merge live-fetched models into the canonical (registry/DEFAULT) ordering:
// canonical models keep their position; genuinely-new API models are appended.
// Prevents provider API ordering (e.g. zai returning glm-5.2 first) from
// scrambling the curated newest-first order in the dropdown.
function mergeDiscoveredIntoCanonical(provider, fetched) {
  const pkey = resolveProviderKey(provider);
  const canonical = discoveredModelCache[pkey] || discoveredModelCache[provider];
  if (!canonical?.buckets) return fetched;
  const out = { ...fetched, buckets: { ...fetched.buckets } };
  for (const surface of Object.keys(out.buckets)) {
    const canonBucket = canonical.buckets[surface];
    if (!Array.isArray(canonBucket) || canonBucket.length === 0) continue;
    const canonIds = new Set(canonBucket.map((m) => (m.id || "").toLowerCase()));
    const canonLookup = new Map(canonBucket.map((m) => [(m.id || "").toLowerCase(), m]));
    const seen = new Set();
    const mergedList = [];
    for (const m of canonBucket) {
      const idKey = (m.id || "").toLowerCase();
      if (seen.has(idKey)) continue;
      seen.add(idKey);
      // Prefer live label (fresher ctx/pricing) but keep canonical position
      const live = (fetched.buckets[surface] || []).find((fm) => (fm.id || "").toLowerCase() === idKey);
      mergedList.push(live || m);
    }
    for (const fm of fetched.buckets[surface] || []) {
      const idKey = (fm.id || "").toLowerCase();
      if (!seen.has(idKey) && idKey) {
        seen.add(idKey);
        mergedList.push(fm);
      }
    }
    out.buckets[surface] = mergedList;
  }
  return out;
}

// Accepts entries in DEFAULT_MODELS format { id, label } or SURFACE_FALLBACK_MODELS
// format { id, categories, uiPlacement } — both work with renderSurfaceModelOptions.
function normalizeSurfaceBucketMap(bucketMap) {
  const out = {};
  for (const [surface, models] of Object.entries(bucketMap)) {
    out[surface] = (Array.isArray(models) ? models : [])
      .filter((m) => m?.id)
      .map((m) => ({
        ...m,
        id: m.id,
        label: m.label || m.name || m.id,
      }));
  }
  return out;
}

// Return models from the live discovery cache for a given provider + surface.
// Returns null when no live data is available → getSurfaceModels falls through
// to the static getFallbackBucketMap (DEFAULT_MODELS + SURFACE_FALLBACK_MODELS).
function getDiscoveredBucket(provider, surface) {
  const pkey = resolveProviderKey(provider);
  const entry = discoveredModelCache[pkey] || discoveredModelCache[provider];
  if (!entry?.buckets) return null;
  const bucket = entry.buckets[surface];
  return Array.isArray(bucket) && bucket.length > 0 ? bucket : null;
}

// Convert SKILL_PROVIDER_MODELS entries {value,label} → {id,label} for normalizeSurfaceBucketMap.
// Called only after DOMContentLoaded so SKILL_PROVIDER_MODELS is always defined.
function _skillModelsForSurface(surface, provider) {
  // SKILL_PROVIDER_MODELS uses 'imagegen'; surface map uses 'imggen' — normalise key
  const surfaceKey = surface === "imggen" ? "imagegen" : surface;
  try {
    const raw = SKILL_PROVIDER_MODELS[surfaceKey]?.[provider] || [];
    return raw.map((m) => ({
      id: m.value,
      label: m.label,
      riskFlags: m.riskFlags || [],
    }));
  } catch (e) {
    return [];
  }
}

function getFallbackBucketMap(provider) {
  // For skill surfaces: prefer SKILL_PROVIDER_MODELS (comprehensive) over SURFACE_FALLBACK_MODELS (sparse)
  function skillOrFallback(surface, fallbackArr) {
    const skill = _skillModelsForSurface(surface, provider);
    return skill.length > 0 ? skill : fallbackArr || [];
  }
  const pkey = resolveProviderKey(provider);
  return normalizeSurfaceBucketMap({
    mainApi: DEFAULT_MODELS[pkey] || [],
    imggen: skillOrFallback("imggen", SURFACE_FALLBACK_MODELS.imggen?.[provider]),
    videogen: skillOrFallback("videogen", SURFACE_FALLBACK_MODELS.videogen?.[provider]),
    musicgen: skillOrFallback("musicgen", SURFACE_FALLBACK_MODELS.musicgen?.[provider]),
    tts: skillOrFallback("tts", SURFACE_FALLBACK_MODELS.tts?.[provider]),
    stt: skillOrFallback("stt", SURFACE_FALLBACK_MODELS.stt?.[provider]),
    vision: SURFACE_FALLBACK_MODELS.vision?.[provider] || [],
  });
}

function getSurfaceModels(provider, surface) {
  const discoveredBucket = getDiscoveredBucket(provider, surface);
  const fallback = getFallbackBucketMap(provider)[surface] || [];
  // Canonical-order guard: when the curated DEFAULT_MODELS list defines an
  // order for this provider, the returned list must respect it. Stale or
  // foreign-ordered sources (main-process cache, provider API) can't scramble it.
  const applyCanonicalOrder = (list) => {
    const pkey = resolveProviderKey(provider);
    const canon = DEFAULT_MODELS[pkey];
    if (!Array.isArray(canon) || canon.length === 0 || !Array.isArray(list) || list.length === 0) return list;
    const canonIds = canon.map((m) => (m.id || "").toLowerCase());
    const byId = new Map(list.map((m) => [(m.id || "").toLowerCase(), m]));
    const ordered = [];
    for (const cid of canonIds) {
      const m = byId.get(cid);
      if (m) {
        ordered.push(m);
        byId.delete(cid);
      }
    }
    for (const extra of byId.values()) ordered.push(extra);
    return ordered;
  };
  // v2 (2026-07-27): Registry ALWAYS wins when available — it has the freshest
  // data from ai-model-registry.json with pricing, context windows, and capabilities.
  // DEFAULT_MODELS is only a fallback when registry hasn't loaded yet.
  if (surface === "mainApi") {
    // Safety net (2026-09-12): never render a model explicitly flagged non-mainApi
    // (live-fetch entries carry uiPlacement from the IPC classifier)
    const mainSafe = (list) => list.filter((m) => m?.uiPlacement?.mainApiSelectable !== false);
    if (discoveredBucket && discoveredBucket.length > 0) return applyCanonicalOrder(mainSafe(discoveredBucket));
    return applyCanonicalOrder(mainSafe(fallback));
  }
  if (discoveredBucket && discoveredBucket.length > 0) return applyCanonicalOrder(discoveredBucket);
  return applyCanonicalOrder(fallback);
}

// Re-render model dropdowns when registry data loads asynchronously
function refreshModelDropdowns() {
  try {
    const modelSelect = document.getElementById("model-select");
    const providerSelect = document.getElementById("provider-select");
    if (modelSelect && providerSelect?.value) {
      renderSurfaceModelOptions(modelSelect, providerSelect.value, "mainApi", modelSelect.value);
    }
    // Also refresh routing dropdowns if visible
    if (typeof updateRoutingDropdowns === "function") updateRoutingDropdowns();
  } catch (e) {
    console.log("[Registry] refreshModelDropdowns skipped: " + e.message);
  }
}

function renderSurfaceModelOptions(modelSelect, provider, surface, selectedValue = "") {
  if (!modelSelect) return;
  modelSelect.innerHTML = "";

  if (!provider) {
    modelSelect.innerHTML = '<option value="">-- Select provider first --</option>';
    return;
  }

  let surfaceModels = getSurfaceModels(provider, surface);

  // Deduplicate: remove date-suffixed snapshots when clean version exists
  const baseIds = new Set(surfaceModels.map((m) => m.id.toLowerCase()));
  const datePattern = /^(.+)-(\d{4}-?\d{2}-?\d{2})$/;
  surfaceModels = surfaceModels.filter((m) => {
    const match = m.id.match(datePattern);
    if (match) {
      const baseId = match[1].toLowerCase();
      return !baseIds.has(baseId);
    }
    return true;
  });

  // Also deduplicate by label — keep first (most relevant) entry
  const seenLabels = new Map();
  const deduped = [];
  for (const m of surfaceModels) {
    const labelBase = (m.label || m.id)
      .replace(/\s*\(.*\)\s*$/, "")
      .trim()
      .toLowerCase();
    if (!seenLabels.has(labelBase)) {
      seenLabels.set(labelBase, m);
      deduped.push(m);
    }
  }
  surfaceModels = deduped;

  surfaceModels.forEach((m) => {
    const opt = document.createElement("option");
    opt.value = m.id;
    const rf = m.riskFlags || [];
    const riskNote =
      surface === "mainApi" && rf.includes("lower-tpm-than-primary-chat")
        ? " \u26a0\ufe0f"
        : rf.includes("deprecated")
          ? " \u26d4 Retired"
          : rf.includes("retiring")
            ? " \u26a0\ufe0f Retiring"
            : "";
    // Grey-out deprecated/retiring models in ALL dropdowns (API + Capability tabs)
    if (rf.includes("deprecated") || rf.includes("retiring")) {
      opt.style.color = "#999";
      opt.style.fontStyle = "italic";
    }
    // Build capability icons from registry data
    let caps = "";
    if (m.capabilities) {
      if (m.capabilities.imageIn) caps += " \ud83d\udcf7";
      if (m.capabilities.toolCalling) caps += " \ud83d\udd27";
      if (m.capabilities.reasoning) caps += " \ud83e\udde0";
      if (m.capabilities.coding) caps += " \ud83d\udcbb";
    }
    opt.textContent = (m.label || m.id) + caps + riskNote;
    modelSelect.appendChild(opt);
  });

  if (selectedValue && Array.from(modelSelect.options).some((opt) => opt.value === selectedValue)) {
    modelSelect.value = selectedValue;
  }
}

// Pre-fill the Add AI form from a provider card button
function prefillProvider(provider, model) {
  const provSel = document.getElementById("new-key-provider");
  const keyInput = document.getElementById("new-api-key");
  if (provSel) {
    provSel.value = provider;
    updateModelDropdown(model);
    updateProviderHint();
  }
  if (keyInput) keyInput.focus();
  // Scroll to the add form
  const card = document.getElementById("add-key-card");
  if (card) card.scrollIntoView({ behavior: "smooth", block: "nearest" });
  showToast("✅ " + provider + " selected — paste your API key below", "info");
}

// Show contextual hint under provider select
function updateProviderHint() {
  const provider = document.getElementById("new-key-provider")?.value || "";
  const hint = document.getElementById("provider-hint");
  if (!hint) return;
  const isLocal =
    typeof LOCAL_AI_PROVIDERS !== "undefined"
      ? LOCAL_AI_PROVIDERS.has(provider)
      : ["ollama", "lmstudio", "jan", "llamacpp"].includes(provider);
  const customForm = document.getElementById("custom-provider-form");
  const localForm = document.getElementById("local-provider-form");
  if (customForm) customForm.style.display = provider === "custom" ? "block" : "none";
  if (localForm) localForm.style.display = isLocal ? "block" : "none";
  // Pre-fill local URL default when switching provider
  if (isLocal) {
    const defaultUrls = {
      ollama: "http://localhost:11434",
      lmstudio: "http://localhost:1234",
      jan: "http://localhost:1337",
      llamacpp: "http://localhost:8080",
    };
    const urlEl = document.getElementById("local-provider-url");
    if (urlEl && !urlEl.value) urlEl.value = defaultUrls[provider] || "";
  }
  const hints = {
    "x-ai": "🔑 Get your key at console.x.ai — $25 free monthly credits on sign-up",
    google: "🔑 Get your key at aistudio.google.com — Free tier, ~500 req/day, no credit card",
    openai: "🔑 Get your key at platform.openai.com/api-keys — Pay per use",
    anthropic: "🔑 Get your key at console.anthropic.com/settings/keys — Pay per use",
    groq: "🔑 Get your key at console.groq.com/keys — Runs Meta Llama models · Free: 14,400 requests/day",
    cerebras: "🔑 Get your key at cloud.cerebras.ai — Free: 1M tokens/day",
    openrouter:
      "🔑 Get your key at openrouter.ai/keys — One key for 400+ models (OpenAI, Anthropic, Google, etc.). Pick a model below or use Auto.",
    stepfun:
      "🔑 Get your key at platform.stepfun.ai → API Keys. Step 3.5 Flash: 256K ctx · ultra-fast · pay-as-you-go.",
    // ── Coding Plan providers ──
    "zai-coding":
      "🔑 Z.AI Coding Plan — Same API key as pay-as-you-go, routed to the subscription endpoint. Get key: z.ai → API Keys. ✅ Uses subscription quota, NOT account balance.",
    zai: '🔑 Z.AI Balance — Pay-as-you-go. ⚠️ If you have a Coding Plan, choose "Z.AI (Coding Plan)" above. Get key: z.ai → API Keys.',
    "qwen-coding":
      "🔑 Alibaba Coding Plan (International) — DIFFERENT key from standard Qwen. Coding Plan key starts with sk-sp-. Get it: modelstudio.console.alibabacloud.com → Coding Plan → API Keys. Pro plan only ($50/mo · Lite discontinued Mar 2026). Unlocks: Qwen3-Coder, GLM-5, Kimi K2.5, MiniMax M2.5.",
    "qwen-coding-cn":
      "🔑 Alibaba Coding Plan (China region) — Same plan, China endpoint. Key starts with sk-sp-. Get it: bailian.console.aliyun.com → Coding Plan (编码计划) → API Keys.",
    "zai-cn":
      "🔑 Z.AI / Zhipu (China) — Same GLM models, China endpoint (open.bigmodel.cn). Faster for users in mainland China. Get key: open.bigmodel.cn → API Keys.",
    "qwen-cn":
      "🔑 Alibaba Qwen (China) — Qwen3 models, China endpoint (dashscope.aliyuncs.com). Faster for users in mainland China. Get key: bailian.console.aliyun.com → API Keys.",
    "minimax-cn":
      "🔑 MiniMax (China) — abab & m1 models, China endpoint (api.minimaxi.com). Get key: platform.minimaxi.com → API Keys.",
    "moonshot-cn":
      "🔑 Moonshot / Kimi (China) — Kimi K2/K3, China endpoint (api.moonshot.cn). Get key: platform.moonshot.cn → API Keys.",
    "deepseek-cn":
      "🔑 DeepSeek (China) — V4 & R2, China endpoint (api.deepseek.com). Get key: platform.deepseek.com → API Keys.",
    "stepfun-plan":
      "🔑 StepFun Step Plan — Same API key as pay-as-you-go, but routed to the Step Plan subscription endpoint. Get key: platform.stepfun.ai → API Keys. Then subscribe to Step Plan ($6.99–$99/mo). ✅ Uses subscription quota.",
    deepseek:
      "🔑 Get your key at platform.deepseek.com — V4.1 Flash 1017: $0.15/$0.60 per 1M (peak). V4 Pro 0813: $0.66/$1.98.",
    minimax: "🔑 Get your key at platform.minimaxi.com — Cheap, long context",
    mistral: "🔑 Get your key at console.mistral.ai — Free tier available",
    perplexity:
      "🔑 Get your key at perplexity.ai/settings/api — Sonar model powers AI-grounded web search with live citations. Free trial available. Once saved, YOY uses it automatically for all web searches.",
    // ── Local AI — no API key needed ──
    ollama: "🦙 Ollama — Private, free, runs on your machine. Install at ollama.com. No API key needed.",
    lmstudio:
      '🖥️ LM Studio — Download models and run them locally. Start the "Local Server" inside LM Studio first. No API key needed.',
    jan: "🤖 Jan AI — Open-source, runs locally. Enable the API server in Jan settings. No API key needed.",
    llamacpp: '🦙 llama.cpp — Launch with "--port 8080 --host 0.0.0.0". No API key needed.',
    // H8: cohere, azure hints removed — not in dropdown
  };
  if (provider && hints[provider]) {
    hint.style.display = "block";
    hint.textContent = hints[provider];
  } else {
    hint.style.display = "none";
  }
}

// ─── HARDWARE SCANNER (Charles, 29 Mar 2026) ───────────────────────────
function findSavedApiKeyForProvider(provider) {
  if (!provider || !Array.isArray(apiKeys)) return undefined;
  return apiKeys.find((k) => k && k.provider === provider && k.key);
}

// Resolve which API key to use when refreshing/fetching the model list.
// opts: { typedApiKey, provider, allowAnySavedKey }
// Returns: { apiKey: string|null, source: 'typed'|'saved'|null }
function resolveRefreshApiKey({ typedApiKey, provider, allowAnySavedKey = false } = {}) {
  if (typedApiKey) return { apiKey: typedApiKey, source: "typed" };
  const saved = findSavedApiKeyForProvider(provider);
  if (saved && allowAnySavedKey) return { apiKey: saved.key, source: "saved" };
  return { apiKey: null, source: null };
}

const LOCAL_AI_PROVIDERS = new Set(["ollama", "lmstudio", "jan", "llamacpp"]);
const LOCAL_AI_DEFAULTS = {
  ollama: {
    url: "http://localhost:11434",
    hint: '🦙 Ollama running locally. No API key needed. Click "Detect Models" to see installed models.',
  },
  lmstudio: {
    url: "http://localhost:1234",
    hint: '🖥️ LM Studio server. Start the local server in LM Studio first, then click "Detect Models".',
  },
  jan: {
    url: "http://localhost:1337",
    hint: "🤖 Jan AI server. Start the Jan app and enable its local API server.",
  },
  llamacpp: {
    url: "http://localhost:8080",
    hint: "🦙 llama.cpp server. Make sure the server is running with -c flag.",
  },
};

function updateModelDropdown(selectedValue = "") {
  const provider = document.getElementById("new-key-provider").value;
  const modelSelect = document.getElementById("new-key-model");
  if (!modelSelect) return;

  const isLocal = LOCAL_AI_PROVIDERS.has(provider);
  const isCustom = provider === "custom";

  // Show/hide the right form panel
  const customForm = document.getElementById("custom-provider-form");
  const localForm = document.getElementById("local-provider-form");
  if (customForm) customForm.style.display = isCustom ? "block" : "none";
  if (localForm) localForm.style.display = isLocal ? "block" : "none";

  // For local providers: pre-fill defaults and update hint
  if (isLocal) {
    const defaults = LOCAL_AI_DEFAULTS[provider] || {
      url: "",
      hint: "Local AI server",
    };
    const urlEl = document.getElementById("local-provider-url");
    const hintEl = document.getElementById("local-provider-hint");
    // Only pre-fill if empty (don't overwrite user's custom port)
    if (urlEl && !urlEl.value) urlEl.value = defaults.url;
    if (hintEl) hintEl.textContent = defaults.hint;
    // Auto-fetch models in background (no API key needed)
    fetchLocalModels(true /* silent */);
  }

  // Render defaults immediately so the dropdown isn't empty
  renderSurfaceModelOptions(modelSelect, provider, "mainApi", selectedValue);

  // Auto-fetch live models from provider API if we have a key (no button needed)
  if (provider && !isLocal && !isCustom) {
    const typedKey = document.getElementById("new-api-key")?.value?.trim();
    const savedKey = findSavedApiKeyForProvider(provider)?.key;
    const apiKey = typedKey || savedKey;
    if (apiKey && !discoveredModelCache[provider]) {
      // Fetch silently in background — update dropdown when done
      window.YOY?.fetchModels({ provider, apiKey })
        .then((result) => {
          if (result?.success && result.models?.length > 0) {
            const merged = mergeDiscoveredIntoCanonical(provider, {
              models: result.models,
              buckets: result.buckets || {},
              source: "auto-fetch",
            });
            discoveredModelCache[provider] = merged;
            renderSurfaceModelOptions(modelSelect, provider, "mainApi", selectedValue || modelSelect.value);
          }
        })
        .catch((e) =>
          console.warn(
            "[renderer:api-keys-models] auto-fetch models failed:",
            e?.message ? e.message : String(e).slice(0, 200),
          ),
        ); // non-fatal fail — hardcoded list already shown
    }
  }
}

// ── Fetch + populate models from local AI server ────────────────────────
async function fetchLocalModels(silent = false) {
  const provider = document.getElementById("new-key-provider")?.value;
  if (!LOCAL_AI_PROVIDERS.has(provider)) return;

  const baseURL = document.getElementById("local-provider-url")?.value?.trim() || "";
  const statusEl = document.getElementById("local-models-status");
  const btn = document.getElementById("fetch-local-models-btn");
  const modelSelect = document.getElementById("new-key-model");

  if (!silent) {
    if (btn) {
      btn.textContent = "⏳ Detecting…";
      btn.disabled = true;
    }
  }
  if (statusEl) statusEl.textContent = "Connecting…";

  try {
    const result = await window.YOY?.fetchModels({
      provider,
      apiKey: "local",
      baseURL,
    });
    if (result?.success && result.models?.length > 0) {
      discoveredModelCache[provider] = {
        models: result.models,
        buckets: result.buckets || {},
        source: result.source,
      };
      renderSurfaceModelOptions(modelSelect, provider, "mainApi", modelSelect?.value || "");
      if (statusEl)
        statusEl.innerHTML = `✅ ${result.models.length} model${result.models.length !== 1 ? "s" : ""} found · <span style="opacity:0.6">Select one above</span>`;
      if (!silent)
        showToast(`Found ${result.models.length} local model${result.models.length !== 1 ? "s" : ""}`, "success");
    } else {
      const err = result?.error || "Server not reachable";
      if (statusEl) statusEl.innerHTML = `⚠️ ${_akEsc(err)}`;
      if (!silent) showToast(err, "warning");
    }
  } catch (e) {
    if (statusEl) statusEl.textContent = "⚠️ Could not connect";
    if (!silent) showToast("Could not reach local server: " + e.message, "error");
  } finally {
    if (btn) {
      btn.textContent = "Detect Models";
      btn.disabled = false;
    }
  }
}
