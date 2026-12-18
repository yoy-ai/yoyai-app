// relay-endpoint-table-family.js — provider endpoint table extracted from
// relay-ai-methods.js callAI (AME C660). Band byte-verbatim (pre-cut L79-111,
// host blob b62d18627f5dbf154a46b34a2ea6e739358798a4). The google entry binds
// to the factory's injected `model` param — same identifier as the original
// callAI parameter, so the table text is untouched. Factory pattern: explicit
// deps, zero module-scope captures.

function makeProviderEndpoints(model) {
    const endpoints = {
      // Major cloud providers
      openai: "https://api.openai.com/v1/chat/completions",
      anthropic: "https://api.anthropic.com/v1/messages", // custom format
      "anthropic-claude": "https://api.anthropic.com/v1/messages",
      google: "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent",
      groq: "https://api.groq.com/openai/v1/chat/completions",
      minimax: "https://api.minimaxi.chat/v1/text/chatcompletion_v2",
      deepseek: "https://api.deepseek.com/v1/chat/completions",
      mistral: "https://api.mistral.ai/v1/chat/completions",
      xai: "https://api.x.ai/v1/chat/completions",
      "x-ai": "https://api.x.ai/v1/chat/completions",
      cerebras: "https://api.cerebras.ai/v1/chat/completions",
      cohere: "https://api.cohere.com/v2/chat",
      perplexity: "https://api.perplexity.ai/chat/completions",
      together: "https://api.together.xyz/v1/chat/completions",
      // China / Asia providers (international API access)
      qwen: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
      moonshot: "https://api.moonshot.ai/v1/chat/completions", // intl
      "moonshot-cn": "https://api.moonshot.cn/v1/chat/completions", // China only — do not use for international
      zhipu: "https://api.z.ai/api/paas/v4/chat/completions",
      yi: "https://api.01.ai/v1/chat/completions",
      stepfun: "https://api.stepfun.ai/v1/chat/completions",
      // ── Coding Plan providers — subscription quota endpoints ──────────────
      "zai-coding": "https://api.z.ai/api/coding/paas/v4/chat/completions",
      zai: "https://api.z.ai/api/paas/v4/chat/completions",
      "qwen-coding": "https://coding-intl.dashscope.aliyuncs.com/v1/chat/completions",
      "qwen-coding-cn": "https://coding.dashscope.aliyuncs.com/v1/chat/completions",
      "stepfun-plan": "https://api.stepfun.ai/step_plan/v1/chat/completions",
      // Local
      ollama: "http://127.0.0.1:11434/v1/chat/completions", // Force IPv4
      lmstudio: "http://127.0.0.1:1234/v1/chat/completions",
    };
  return endpoints;
}

// [AME C661] callAIWithTools endpoint table — byte-verbatim (pre-cut
// relay-ai-methods.js L416-441 vs pre-C661 HEAD d929cd3b). Strict subset
// of the callAI table (no anthropic/google custom-format keys, no
// moonshot-cn): kept a SEPARATE factory so fallback resolution
// endpoints[provider] || endpoints.minimax stays behaviour-identical —
// do not merge the two tables.
function makeToolCallEndpoints() {
      const endpoints = {
        openai: "https://api.openai.com/v1/chat/completions",
        groq: "https://api.groq.com/openai/v1/chat/completions",
        minimax: "https://api.minimaxi.chat/v1/text/chatcompletion_v2",
        deepseek: "https://api.deepseek.com/v1/chat/completions",
        mistral: "https://api.mistral.ai/v1/chat/completions",
        xai: "https://api.x.ai/v1/chat/completions",
        "x-ai": "https://api.x.ai/v1/chat/completions",
        cerebras: "https://api.cerebras.ai/v1/chat/completions",
        cohere: "https://api.cohere.com/v2/chat",
        perplexity: "https://api.perplexity.ai/chat/completions",
        together: "https://api.together.xyz/v1/chat/completions",
        qwen: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
        moonshot: "https://api.moonshot.ai/v1/chat/completions",
        zhipu: "https://api.z.ai/api/paas/v4/chat/completions",
        yi: "https://api.01.ai/v1/chat/completions",
        stepfun: "https://api.stepfun.ai/v1/chat/completions",
        // ── Coding Plan providers ──────────────────────────────────────────
        "zai-coding": "https://api.z.ai/api/coding/paas/v4/chat/completions",
        zai: "https://api.z.ai/api/paas/v4/chat/completions",
        "qwen-coding": "https://coding-intl.dashscope.aliyuncs.com/v1/chat/completions",
        "qwen-coding-cn": "https://coding.dashscope.aliyuncs.com/v1/chat/completions",
        "stepfun-plan": "https://api.stepfun.ai/step_plan/v1/chat/completions",
        ollama: "http://127.0.0.1:11434/v1/chat/completions", // Force IPv4
        lmstudio: "http://127.0.0.1:1234/v1/chat/completions",
      };
  return endpoints;
}

module.exports = { makeProviderEndpoints, makeToolCallEndpoints };
