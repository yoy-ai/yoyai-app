/**
 * CoT prefix builder — extracted from SDKAgent static (AME C247 knife-Q).
 * Verbatim from agent.js _cotPrefix L744-779; pure function, zero deps.
 * Returns "" for providers with native thinking; CoT prompt text otherwise.
 */
function cotPrefix(provider, modelName, depth) {
  if (!depth || depth === 0) return "";

  // These have native thinking — no CoT needed
  if (provider === "anthropic") return "";
  if (provider === "openai" && /^o[134]/.test(modelName || "")) return "";
  if (provider === "google" && /gemini-2\.5/.test(modelName || "")) return "";
  if (provider === "ollama") return ""; // handled via providerOptions

  // OpenAI-compatible providers with native thinking APIs — no CoT needed
  const _nativeCompatThinkers = [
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
  if (_nativeCompatThinkers.includes(provider)) return "";

  // All other providers (standard GPT-4o, Llama, Mistral, etc.)
  const intensity = [
    "",
    "carefully",
    "deeply and methodically, step by step",
    "exhaustively — consider all angles, edge cases, and alternatives step by step",
  ][Math.min(depth, 3)];
  return `Before answering, think ${intensity} through the problem. Work through your reasoning, then give your final response.\n\n`;
}

module.exports = { cotPrefix };
