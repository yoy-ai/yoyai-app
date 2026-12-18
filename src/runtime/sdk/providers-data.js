// providers-data.js — pure data zones extracted from providers.js [AME C43]
// Byte-verbatim carry @ pre-split HEAD. Four top-level data maps:
//   COMPAT_PROVIDERS       — OpenAI-compatible provider registry
//   MODEL_LABELS           — model display labels for logging
//   DEEPSEEK_API_ALIASES   — display id / legacy name → official API name
//   SMART_ROUTE_TIERS      — per-provider simple/medium/complex tier models
// Purity contract: zero require, zero functions, zero interpolation — data only.
// Head folds all four back via a 4-symbol destructure require (identity, not copy).

// ── OpenAI-compatible provider registry ─────────────────────────────────────
const COMPAT_PROVIDERS = {
  // All of these speak the OpenAI /v1/chat/completions spec — handled via createOpenAI
  // ── OpenRouter — OpenAI-compatible aggregator (models like "openai/gpt-4o") ──
  // Model id "auto" enables OpenRouter's smart routing. Keys without a pinned
  // model fall back to auto so switching to OpenRouter always works.
  openrouter: {
    baseURL: "https://openrouter.ai/api/v1",
    defaultModel: "auto",
    compatibility: "compatible",
    displayName: "OpenRouter",
  },
  groq: {
    baseURL: "https://api.groq.com/openai/v1",
    defaultModel: "llama-3.3-70b-versatile",
    compatibility: "compatible",
    thinking: "reasoning_effort", // Groq: reasoning_effort param (low/medium/high)
  },
  deepseek: {
    baseURL: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-flash",
    compatibility: "compatible",
    thinking: "deepseek_thinking", // DeepSeek: thinking.type + reasoning_effort
  },
  mistral: {
    baseURL: "https://api.mistral.ai/v1",
    defaultModel: "mistral-small-latest",
    compatibility: "compatible",
    thinking: "reasoning_effort", // Mistral: reasoning_effort param (none/high)
  },
  "x-ai": {
    baseURL: "https://api.x.ai/v1",
    defaultModel: "grok-3-mini",
    compatibility: "compatible",
    thinking: "reasoning_effort", // xAI: reasoning_effort param (low/medium/high)
  },
  minimax: {
    baseURL: "https://api.minimax.io/v1",
    defaultModel: "MiniMax-M2.5",
    compatibility: "compatible",
    thinking: "minimax_reasoning", // MiniMax: reasoning.effort (low/medium/high)
  },
  cerebras: {
    baseURL: "https://api.cerebras.ai/v1",
    defaultModel: "llama-3.3-70b",
    compatibility: "compatible",
  },
  perplexity: {
    baseURL: "https://api.perplexity.ai",
    defaultModel: "sonar-pro",
    compatibility: "compatible",
  },
  // ── Local AI runtimes — OpenAI-compatible servers running on localhost ──
  // No real API key needed. User adds these in API Keys tab with a dummy key.
  // Port and model are resolved from user config or runtime defaults.
  // ═══════════════════════════════════════════════════════════════════════════
  // CODING PLAN PROVIDERS — separate endpoints, subscription billing
  // These providers require a specific base URL to use subscription quota.
  // Using the wrong URL silently bills your balance instead. Always use these
  // named entries — never mix coding plan keys with standard provider entries.
  // ═══════════════════════════════════════════════════════════════════════════

  // ── Z.AI CODING PLAN (GLM) ───────────────────────────────────────────────
  // Same key, different endpoint.
  // Standard (pay-as-you-go): api.z.ai/api/paas/v4/
  // Coding Plan:              api.z.ai/api/coding/paas/v4/
  "zai-coding": {
    baseURL: "https://api.z.ai/api/coding/paas/v4/",
    defaultModel: "glm-5.2",
    compatibility: "compatible",
    thinking: "zai_thinking", // Z.AI: thinking.type param via custom fetch
    displayName: "Z.AI (Coding Plan)",
  },
  zai: {
    baseURL: "https://api.z.ai/api/paas/v4/",
    defaultModel: "glm-5.2",
    compatibility: "compatible",
    displayName: "Z.AI (Balance)",
  },

  // ── ALIBABA CLOUD CODING PLAN (Qwen / DashScope) ─────────────────────────
  // DIFFERENT key AND different endpoint.
  // Standard key: sk-xxxxx    Coding Plan key: sk-sp-xxxxx
  // Standard:     dashscope-intl.aliyuncs.com/compatible-mode/v1
  // Coding Plan:  coding-intl.dashscope.aliyuncs.com/v1
  // Models available: qwen3-coder-plus, qwen3-coder-next, qwen3.5-plus,
  //   qwen3-max, glm-5, glm-4.7, kimi-k2.5, minimax-m2.5
  // Note: Lite plan discontinued Mar 20 2026. Only Pro ($50/month) available.
  "qwen-coding": {
    baseURL: "https://coding-intl.dashscope.aliyuncs.com/v1",
    defaultModel: "qwen3-coder-plus",
    compatibility: "compatible",
    thinking: "qwen_thinking", // Qwen: enable_thinking param
    displayName: "Alibaba Coding Plan (International)",
  },
  "qwen-coding-cn": {
    baseURL: "https://coding.dashscope.aliyuncs.com/v1",
    defaultModel: "qwen3-coder-plus",
    compatibility: "compatible",
    thinking: "qwen_thinking", // Qwen: enable_thinking param
    displayName: "Alibaba Coding Plan (China)",
  },
  // ── Qwen (DashScope standard API — non-coding plan users) ──
  qwen: {
    baseURL: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen-plus",
    compatibility: "compatible",
    thinking: "qwen_thinking",
  },

  // ── STEPFUN STEP PLAN ────────────────────────────────────────────────────
  // Same key, different endpoint.
  // Standard:  api.stepfun.ai/v1
  // Step Plan: api.stepfun.ai/step_plan/v1
  // Plans: Mini $6.99 / Plus $9.99 / Pro $29 / Max $99/month
  // Context: 256K. Models: step-3.5-flash-2603, step-3.5-flash
  "stepfun-plan": {
    baseURL: "https://api.stepfun.ai/step_plan/v1",
    defaultModel: "step-3.5-flash-2603",
    compatibility: "compatible",
    displayName: "StepFun (Step Plan)",
  },

  // ── REMOVED: Ollama — replaced by internal ONNX embedding (Boss mandate May 2026)
  // Local AI providers remain: lmstudio, jan, llamacpp, custom
  lmstudio: {
    baseURL: "http://localhost:1234/v1", // LM Studio default server port
    defaultModel: "", // user selects model inside LM Studio — auto-probed on connect
    compatibility: "compatible",
    local: true,
  },
  jan: {
    baseURL: "http://localhost:1337/v1", // Jan default API port
    defaultModel: "",
    compatibility: "compatible",
    local: true,
  },
  llamacpp: {
    baseURL: "http://localhost:8080", // llama.cpp server default
    defaultModel: "",
    compatibility: "compatible",
    local: true,
  },
  // Ollama SERVER re-registered (2026-09-18): the Ollama bridge/auto-installer was
  // removed per Boss mandate, but the server itself speaks OpenAI-compat at :11434/v1.
  // Existing user keys with provider:"ollama" (created by the Advanced-tab bridge)
  // were silently skipped before this entry existed.
  ollama: {
    baseURL: "http://localhost:11434/v1",
    defaultModel: "qwen2.5:3b",
    compatibility: "compatible",
    local: true,
  },
  // ── Generic custom endpoint — user-supplied URL (Advanced tab or API Keys "Custom") ──
  // baseURL is a placeholder; always overridden by entry.baseURL from the key entry.
  // Adding this entry means provider==='custom' is handled by the COMPAT_PROVIDERS block
  // instead of being silently skipped. No separate handler needed.
  custom: {
    baseURL: "http://localhost:8080/v1", // placeholder — always overridden by entry.baseURL
    defaultModel: "local-model",
    compatibility: "compatible",
  },

  moonshot: {
    baseURL: "https://api.moonshot.ai/v1",
    defaultModel: "kimi-k2.5",
    compatibility: "compatible",
    displayName: "Moonshot/Kimi (International)",
  },

  // ── CHINA-DOMESTIC PROVIDERS ──────────────────────────────────────────────
  // China local platforms (open.bigmodel.cn, dashscope.aliyuncs.com, etc).
  // Different registration site, pricing, and endpoint from international.
  // Treated as SEPARATE providers per Boss directive — same model family,
  // different platform/endpoint/key. Must be defined in COMPAT_PROVIDERS or
  // selectModel silently skips them → "No AI provider configured".
  "zai-cn": {
    baseURL: "https://open.bigmodel.cn/api/paas/v4",
    defaultModel: "glm-5.2",
    compatibility: "compatible",
    thinking: "zai_thinking",
    displayName: "Z.AI / Zhipu (China)",
  },
  zhipu: {
    baseURL: "https://open.bigmodel.cn/api/paas/v4",
    defaultModel: "glm-5.2",
    compatibility: "compatible",
    thinking: "zai_thinking",
    displayName: "Zhipu BigModel (China)",
  },
  "qwen-cn": {
    baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen3-max",
    compatibility: "compatible",
    thinking: "qwen_thinking",
    displayName: "Qwen (China)",
  },
  "deepseek-cn": {
    baseURL: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-flash",
    compatibility: "compatible",
    thinking: "deepseek_thinking",
    displayName: "DeepSeek (China)",
  },
  "minimax-cn": {
    baseURL: "https://api.minimaxi.com/v1",
    defaultModel: "MiniMax-M2.5",
    compatibility: "compatible",
    thinking: "minimax_reasoning",
    displayName: "MiniMax (China)",
  },
  "moonshot-cn": {
    baseURL: "https://api.moonshot.cn/v1",
    defaultModel: "kimi-k2.5",
    compatibility: "compatible",
    displayName: "Moonshot/Kimi (China)",
  },
  // ── CHINA-ONLY PROVIDERS (no international variant) ──────────────────────
  doubao: {
    baseURL: "https://ark.cn-beijing.volces.com/api/v3",
    defaultModel: "doubao-seed-2.0",
    compatibility: "compatible",
    displayName: "Doubao (Volcengine)",
  },
  ernie: {
    baseURL: "https://qianfan.baidubce.com/v2",
    defaultModel: "ernie-5.1",
    compatibility: "compatible",
    displayName: "ERNIE (Baidu)",
  },
  hunyuan: {
    baseURL: "https://api.hunyuan.cloud.tencent.com/v1",
    defaultModel: "hunyuan-turbos-latest",
    compatibility: "compatible",
    displayName: "Hunyuan (Tencent)",
  },
};

// ── Model label for logging ──────────────────────────────────────────────────
const MODEL_LABELS = {
  // Anthropic
  "claude-sonnet-4-6": "Claude Sonnet 4.6",
  "claude-sonnet-4-5": "Claude Sonnet 4.5",
  "claude-opus-4": "Claude Opus 4",
  "claude-haiku-3-5": "Claude Haiku 3.5",
  "claude-opus-4-7": "Claude Opus 4.7",
  "claude-haiku-4-5": "Claude Haiku 4.5",
  // OpenAI
  "gpt-5.4": "GPT-5.4",
  "gpt-5.4-mini": "GPT-5.4 mini",
  "gpt-5.4-nano": "GPT-5.4 nano",
  "gpt-5.5": "GPT-5.5",
  "gpt-5.5-pro": "GPT-5.5 Pro",
  "gpt-4.1": "GPT-4.1",
  "gpt-4.1-mini": "GPT-4.1 mini",
  "gpt-4.1-nano": "GPT-4.1 nano",
  "gpt-4o": "GPT-4o",
  "gpt-4o-mini": "GPT-4o Mini",
  // Google
  "gemini-2.0-flash": "Gemini 2.0 Flash",
  "gemini-2.5-pro-preview": "Gemini 2.5 Pro",
  "gemini-3.1-pro-preview": "Gemini 3.1 Pro", // gemini-3-pro-preview discontinued Mar 26 2026
  "gemini-3.1-flash-lite": "Gemini 3.1 Flash Lite",
  "gemini-2.5-flash": "Gemini 2.5 Flash",
  "gemini-1.5-pro": "Gemini 1.5 Pro",
  // Z.AI / GLM (Zhipu)
  "glm-5.2": "GLM-5.2 (Z.AI · Latest)",
  "glm-5.1": "GLM-5.1 (Z.AI)",
  "glm-5": "GLM-5 (Z.AI)",
  "glm-5-turbo": "GLM-5 Turbo (Z.AI)",
  "glm-5v-turbo": "GLM-5V Turbo (Z.AI · Vision)",
  "glm-4.7": "GLM-4.7 (Z.AI)",
  "glm-4.7-flash": "GLM-4.7 Flash (Z.AI)",
  "glm-4.7-flashx": "GLM-4.7 FlashX (Z.AI)",
  // Qwen Coding Plan models
  "qwen3-coder-plus": "Qwen3 Coder Plus (Alibaba Coding Plan)",
  "qwen3-coder-next": "Qwen3 Coder Next (Alibaba Coding Plan)",
  "qwen3.5-plus": "Qwen3.5 Plus (Alibaba Coding Plan)",
  "qwen3-max": "Qwen3 Max (Alibaba Coding Plan)",
  "minimax-m2.5": "MiniMax M2.5 (via Alibaba Coding Plan)",
  // StepFun Step Plan
  "step-3.7-flash": "Step 3.7 Flash (StepFun · Vision)",
  "step-1o-turbo-vision": "Step-1o Turbo Vision (StepFun)",
  "step-3.5-flash-2603": "Step 3.5 Flash 2603 (StepFun Plan)",
  "step-3.5-flash": "Step 3.5 Flash (StepFun Plan)",
  // Kimi Code (separate key, same Moonshot endpoint)
  "kimi-code": "Kimi Code (Moonshot · sk-kimi- key)",
  "kimi-k2.5": "Kimi K2.5 (Moonshot)",
  "kimi-latest": "Kimi Latest (Moonshot)",
  // Other providers
  "llama-3.3-70b-versatile": "Llama 3.3 70B (Groq)",
  "deepseek-chat": "DeepSeek Chat",
  "deepseek-reasoner": "DeepSeek Reasoner",
  "deepseek-flash": "DeepSeek V4.1 Flash (1017)",
  "deepseek-v4.1-flash": "DeepSeek V4.1 Flash",
  "deepseek-v4-pro": "DeepSeek V4 Pro (0813)",
  "deepseek-v4-flash": "DeepSeek V4 Flash (legacy)",
  "mistral-small-latest": "Mistral Small",
  "grok-4-20": "Grok 4.20",
  "grok-4.3": "Grok 4.3",
  "grok-3": "Grok 3",
  "grok-3-mini": "Grok 3 Mini",
  "grok-2-1212": "Grok 2",
  "MiniMax-Text-01": "MiniMax",
  "llama-3.3-70b": "Llama 3.3 70B (Cerebras)",
  "llama-3.1-sonar-large-128k-online": "Perplexity Sonar",
  "sonar-pro": "Perplexity Sonar Pro",
  sonar: "Perplexity Sonar",
};

// ── DeepSeek: display id / legacy name → official API model name ─────────────
// Source: https://api-docs.deepseek.com/quick_start/pricing (verified 2026-11-08)
// The official API accepts ONLY "deepseek-flash" (serves DeepSeek-V4.1-Flash,
// vision-capable, 1M ctx) and "deepseek-v4-pro". Everything else — our own UI
// display ids and DeepSeek's retired legacy names — must be mapped first, or the
// API rejects the request with "The supported API model names are ...".
const DEEPSEEK_API_ALIASES = {
  "deepseek-flash": "deepseek-flash",
  "deepseek-v4.1-flash": "deepseek-flash",
  "deepseek-v4-flash": "deepseek-flash",
  "deepseek-v4-flash-vision-exp": "deepseek-flash",
  "deepseek-v4": "deepseek-flash",
  "deepseek-chat": "deepseek-flash",
  "deepseek-reasoner": "deepseek-flash",
  "deepseek-v4-pro": "deepseek-v4-pro",
};

// Keep models updated as providers release new versions.
const SMART_ROUTE_TIERS = {
  // ═══ Z.AI (GLM) — YOY's default provider ═══
  zai: {
    performance: { complex: "glm-5.2", medium: "glm-5", simple: "glm-5-turbo" },
    balanced: { complex: "glm-5.2", medium: "glm-5", simple: "glm-5-turbo" },
    value: { complex: "glm-5", medium: "glm-5-turbo", simple: "glm-5-turbo" },
  },
  // Coding-Plan-covered flash models only; enforcement owner: codingPlanModel (router + registry).
  "zai-coding": {
    performance: { complex: "glm-5.3-flash", medium: "glm-5.3-flash", simple: "glm-4.7-flash" },
    balanced: { complex: "glm-5.3-flash", medium: "glm-5.3-flash", simple: "glm-4.7-flash" },
    value: { complex: "glm-5.3-flash", medium: "glm-4.7-flash", simple: "glm-4.7-flash" },
  },
  // ═══ Anthropic (Claude) ═══
  anthropic: {
    performance: { complex: "claude-opus-4-8", medium: "claude-sonnet-4-6", simple: "claude-haiku-4-5" },
    balanced: { complex: "claude-sonnet-4-6", medium: "claude-sonnet-4-6", simple: "claude-haiku-4-5" },
    value: { complex: "claude-sonnet-4-6", medium: "claude-haiku-4-5", simple: "claude-haiku-4-5" },
  },
  // ═══ OpenAI (GPT) ═══
  openai: {
    performance: { complex: "gpt-5.6-sol", medium: "gpt-5.6-terra", simple: "gpt-5.6-luna" },
    balanced: { complex: "gpt-5.6-terra", medium: "gpt-5.6-luna", simple: "gpt-5.6-luna" },
    value: { complex: "gpt-5.6-luna", medium: "gpt-5.6-luna", simple: "gpt-5.6-luna" },
  },
  // ═══ Google (Gemini) ═══
  google: {
    performance: { complex: "gemini-3.1-pro", medium: "gemini-3.5-flash", simple: "gemini-3.5-flash-lite" },
    balanced: { complex: "gemini-3.5-flash", medium: "gemini-3.5-flash", simple: "gemini-3.5-flash-lite" },
    value: { complex: "gemini-3.5-flash", medium: "gemini-3.5-flash-lite", simple: "gemini-3.5-flash-lite" },
  },
  // ═══ xAI (Grok) ═══
  "x-ai": {
    performance: { complex: "grok-4.5", medium: "grok-4.3", simple: "grok-4.1-fast" },
    balanced: { complex: "grok-4.3", medium: "grok-4.1-fast", simple: "grok-4.1-fast" },
    value: { complex: "grok-4.1-fast", medium: "grok-4.1-fast", simple: "grok-4.1-fast" },
  },
  // ═══ Groq (fast inference) ═══
  groq: {
    performance: {
      complex: "llama-3.3-70b-versatile",
      medium: "llama-3.3-70b-versatile",
      simple: "llama-3.1-8b-instant",
    },
    balanced: { complex: "llama-3.3-70b-versatile", medium: "llama-3.1-8b-instant", simple: "llama-3.1-8b-instant" },
    value: { complex: "llama-3.1-8b-instant", medium: "llama-3.1-8b-instant", simple: "llama-3.1-8b-instant" },
  },
  // ═══ DeepSeek ═══
  deepseek: {
    performance: { complex: "deepseek-v4-pro", medium: "deepseek-flash", simple: "deepseek-flash" },
    balanced: { complex: "deepseek-flash", medium: "deepseek-flash", simple: "deepseek-flash" },
    value: { complex: "deepseek-flash", medium: "deepseek-flash", simple: "deepseek-flash" },
  },
  // ═══ Qwen (Alibaba DashScope) ═══
  qwen: {
    performance: { complex: "qwen3.7-max", medium: "qwen3.5-plus", simple: "qwen3.5-flash" },
    balanced: { complex: "qwen3.5-plus", medium: "qwen3.5-flash", simple: "qwen3.5-flash" },
    value: { complex: "qwen3.5-flash", medium: "qwen3.5-flash", simple: "qwen-turbo-latest" },
  },

  // ═══ Mistral ═══
  mistral: {
    performance: { complex: "mistral-large-3", medium: "mistral-medium-3.5", simple: "mistral-small-4" },
    balanced: { complex: "mistral-medium-3.5", medium: "mistral-small-4", simple: "mistral-small-4" },
    value: { complex: "mistral-small-4", medium: "mistral-small-4", simple: "mistral-small-4" },
  },
  // ═══ Perplexity ═══
  perplexity: {
    performance: { complex: "sonar-pro", medium: "sonar", simple: "sonar" },
    balanced: { complex: "sonar", medium: "sonar", simple: "sonar" },
    value: { complex: "sonar", medium: "sonar", simple: "sonar" },
  },
  // ═══ MiniMax ═══
  minimax: {
    performance: { complex: "MiniMax-Text-01", medium: "MiniMax-Text-01", simple: "MiniMax-M2.5" },
    balanced: { complex: "MiniMax-Text-01", medium: "MiniMax-M2.5", simple: "MiniMax-M2.5" },
    value: { complex: "MiniMax-M2.5", medium: "MiniMax-M2.5", simple: "MiniMax-M2.5" },
  },
  // ═══ Cerebras ═══
  cerebras: {
    performance: { complex: "llama-3.3-70b", medium: "llama-3.3-70b", simple: "llama-3.1-8b" },
    balanced: { complex: "llama-3.3-70b", medium: "llama-3.1-8b", simple: "llama-3.1-8b" },
    value: { complex: "llama-3.1-8b", medium: "llama-3.1-8b", simple: "llama-3.1-8b" },
  },
  // ═══ Custom (local endpoint — no tier variation) ═══
  custom: {
    performance: { complex: "custom-model", medium: "custom-model", simple: "custom-model" },
    balanced: { complex: "custom-model", medium: "custom-model", simple: "custom-model" },
    value: { complex: "custom-model", medium: "custom-model", simple: "custom-model" },
  },
};

// ── [MS-CERT 10.1.2.10 2026-10-27] Provider-id canonicalisation ─────────────
// Provider ids are resolved as EXACT object keys (COMPAT_PROVIDERS[id]).
// A saved entry written as "Z.AI", " OpenRouter " or "gemini" used to fall
// through every branch of selectModel() and end as the misleading
// "No AI provider configured" — the exact string that caused 6 Store
// rejections. Canonicalise on READ so a human-typed id still routes.
const PROVIDER_ID_ALIASES = {
  "z.ai": "zai",
  "z-ai": "zai",
  z_ai: "zai",
  "zai-coding": "zai",
  "open-router": "openrouter",
  open_router: "openrouter",
  "google-gemini": "google",
  gemini: "google",
  "lm-studio": "lmstudio",
  lm_studio: "lmstudio",
  "llama.cpp": "llamacpp",
  "llama-cpp": "llamacpp",
  "llamacpp-server": "llamacpp",
};

function normalizeProviderId(raw) {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return "";
  if (COMPAT_PROVIDERS[trimmed]) return trimmed;
  if (trimmed === "anthropic" || trimmed === "openai" || trimmed === "google") return trimmed;
  if (PROVIDER_ID_ALIASES[trimmed]) return PROVIDER_ID_ALIASES[trimmed];
  // tolerate mixed separators: "open router" / "open_router" / "open-router"
  const squeezed = trimmed.replace(/[\s_.\-]+/g, "");
  if (COMPAT_PROVIDERS[squeezed]) return squeezed;
  if (PROVIDER_ID_ALIASES[squeezed]) return PROVIDER_ID_ALIASES[squeezed];
  return trimmed; // unknown id is returned unchanged so diagnostics can name it
}

module.exports = {
  COMPAT_PROVIDERS,
  MODEL_LABELS,
  DEEPSEEK_API_ALIASES,
  SMART_ROUTE_TIERS,
  PROVIDER_ID_ALIASES,
  normalizeProviderId,
};
