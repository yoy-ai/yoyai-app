// relay-supports-tools-family.js — supportsTools provider list extracted from
// relay-ai-methods.js callAIWithTools (AME C662). Band byte-verbatim (pre-cut
// L376-402, host blob 8a114fcfe1438018c0e7a1e5999cbe920edab4f5, band md5 e6b78cc008f6996b95d9ef43540a10e1). The 22-entry array text is
// untouched. Factory pattern: explicit deps (provider, tools), zero module-scope
// captures. Fallback path only — MAX_TOOL_ROUNDS loop lives in the host.

function makeSupportsTools(provider, tools) {
  // Providers that support function calling via OpenAI-compatible format
  // Updated 2026-03-30: all providers that support tool/function calling per registry v2
  const supportsTools =
    [
      "openai",
      "anthropic",
      "google",
      "groq",
      "minimax",
      "deepseek",
      "mistral",
      "xai",
      "x-ai",
      "cerebras",
      "cohere",
      "together",
      "qwen",
      "moonshot",
      "zhipu",
      "yi",
      "stepfun",
      "stepfun-plan",
      "zai",
      "zai-coding",
      "qwen-coding",
      "qwen-coding-cn",
    ].includes(provider) && tools.length > 0;
  return supportsTools;
}

module.exports = { makeSupportsTools };
