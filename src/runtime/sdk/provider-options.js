/**
 * Provider options builder — extracted from SDKAgent static (AME C246 knife-P).
 * Verbatim from agent.js _buildProviderOptions L735-785; deps injected:
 *   thinkBudget(d) -> SDKAgent.thinkBudget (static, stays in agent.js)
 *   setCompatThinkingDepth -> ./providers (import lives in agent.js)
 */
function buildProviderOptions({ thinkBudget, setCompatThinkingDepth }, provider, modelName, depth) {
  if (!depth || depth === 0) return undefined;

  // Anthropic — native extended thinking
  // 2026-05-17: Removed outputLimit clamping (Boss directive).
  // The @ai-sdk/anthropic SDK knows each model's max and handles clamping internally.
  // We pass the raw budget — the SDK ensures budget_tokens < max_tokens automatically.
  if (provider === "anthropic") {
    const budget = thinkBudget(depth);
    return { anthropic: { thinking: { type: "enabled", budgetTokens: budget } } };
  }

  // OpenAI — reasoningEffort for o-series (o1, o3, o4-mini, etc.)
  if (provider === "openai" && /^o[134]|gpt-5|gpt-6/.test(modelName || "")) {
    const effort = depth > 0 ? "high" : "low"; // MAX from Think onwards (Boss directive)
    return { openai: { reasoningEffort: effort } };
  }

  // Google — thinkingBudget for Gemini 2.5+
  if (provider === "google" && /gemini-(2\.5|3)/.test(modelName || "")) {
    const budget = depth > 0 ? 16384 : 0; // MAX from Think onwards (Boss directive)
    return { google: { thinkingConfig: { thinkingBudget: budget } } };
  }

  // Ollama — try native think:true (Qwen3 supports this)
  if (provider === "ollama") {
    return { ollama: { think: true } };
  }

  // ── OpenAI-compatible providers with native thinking APIs ──────────────
  // These use custom fetch wrappers to inject provider-specific thinking params.
  // The fetch wrapper reads the depth flag set here.
  const _COMPAT_THINKING_PROVIDERS = [
    "zai",
    "zai-coding",
    "deepseek",
    "mistral",
    "groq",
    "minimax",
    "x-ai",
    "qwen-coding",
    "qwen-coding-cn",
  ];
  if (_COMPAT_THINKING_PROVIDERS.includes(provider)) {
    setCompatThinkingDepth(provider, depth);
    return { __compatThinking: true };
  }

  // All others: no native option — falls through to CoT prompt injection
  return undefined;
}

module.exports = { buildProviderOptions };
