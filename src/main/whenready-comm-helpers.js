/**
 * Shared helpers for whenReady COMM module — dedup of the two formerly
 * inline AI-credential resolvers + MLX/Ollama local fallbacks (AME C180).
 * Seg2 (runtimeAiProcessor) and seg3 (router.setAIProcessor) carried two
 * near-identical copies; both call sites now delegate here. Log strings and
 * return shapes are preserved exactly via the `tag` parameter.
 */
'use strict';

/**
 * Resolve API credentials from config.apiKeys, honouring caller preferences.
 * Returns every variable both former call sites (and the QA DEBUG log) computed:
 * primaryApiEntry, preferredProvider, preferredModel, apiEntry, apiKey,
 * resolvedProvider, resolvedModel. Pure function — no side effects.
 */
function resolveAiCredentials(config, wantedProvider, wantedModel) {
  const primaryApiEntry = Array.isArray(config.apiKeys)
    ? config.apiKeys.find((k) => k?.key && k.provider && k.model) || config.apiKeys.find((k) => k?.key)
    : null;
  const preferredProvider = wantedProvider || primaryApiEntry?.provider || null;
  const preferredModel = wantedModel || primaryApiEntry?.model || null;
  const apiEntry = Array.isArray(config.apiKeys)
    ? preferredProvider
      ? config.apiKeys.find((k) => k?.key && k.provider === preferredProvider)
      : primaryApiEntry
    : null;
  const apiKey = apiEntry?.key || null;
  const resolvedProvider = apiEntry?.provider || preferredProvider;
  const resolvedModel = preferredModel || apiEntry?.model || null;
  return {
    primaryApiEntry,
    preferredProvider,
    preferredModel,
    apiEntry,
    apiKey,
    resolvedProvider,
    resolvedModel,
  };
}

/**
 * MLX-first (Apple Silicon) fast-path attempt — single owner of the MLX arm
 * of the local fallback. Returns model content on success, null otherwise.
 * Verbatim relocation from localAiFallback (C33 → thin orchestrator).
 */
async function _tryMlxFallback(ctx, messages, tag) {
  if (!(ctx.mlxBridge && ctx.IS_APPLE_SILICON)) return null;
  try {
    const mlxStatus = await ctx.mlxBridge.isAvailable();
    if (mlxStatus.available) {
      const mlxResult = await ctx.mlxBridge.chat(messages);
      if (mlxResult?.content) {
        console.log(`[LocalAI] MLX responded (${tag ? `${tag} — ` : ""}Apple Silicon fast path)`);
        return mlxResult.content;
      }
    }
  } catch (e) {
    console.log(`[LocalAI] MLX ${tag ? `${tag} ` : ""}fallback failed:`, e.message);
  }
  return null;
}

/**
 * Ollama fallback attempt (all platforms) — single owner of the Ollama arm,
 * including __YOY_THINK__ think-mode stripping. Returns model content on
 * success, null otherwise. Verbatim relocation from localAiFallback.
 */
async function _tryOllamaFallback(text, messages, tag) {
  try {
    const { OllamaBridge } = require("../runtime/ollama-bridge");
    const bridge = new OllamaBridge({ host: "http://127.0.0.1:11434", defaultModel: "qwen3:1.7b" }); // Force IPv4
    const avail = await bridge.isAvailable().catch(() => ({ available: false }));
    if (avail.available) {
      // Thinking mode: detect __YOY_THINK__ prefix injected by renderer
      const thinkMode = text?.startsWith("__YOY_THINK__");
      const cleanText = thinkMode ? text.replace(/^__YOY_THINK__\s*/, "") : text;
      if (thinkMode) messages[messages.length - 1].content = cleanText;
      const localResult = await bridge.chat(messages, "qwen3:1.7b", { think: thinkMode });
      if (localResult?.content) {
        console.log(`[LocalAI] Ollama responded${tag ? ` (${tag})` : ""}` + (thinkMode ? " (thinking mode)" : ""));
        return localResult.content;
      }
    }
  } catch (e) {
    console.log(`[LocalAI] Ollama ${tag ? `${tag} ` : ""}fallback failed:`, e.message);
  }
  return null;
}

/**
 * MLX-first (Apple Silicon) + Ollama local fallback for when no cloud API is
 * resolved. tag=null emits the legacy (runtimeAiProcessor) log strings;
 * tag="router" emits the router variants verbatim (C179 originals).
 * Returns local model content on success, or null when nothing local answered
 * (caller decides its own "not configured" return shape). Thin orchestrator
 * over _tryMlxFallback/_tryOllamaFallback (CC 33 → within limit).
 */
async function localAiFallback(ctx, text, systemPrompt, tag) {
  const messages = [];
  if (systemPrompt) messages.push({ role: "system", content: systemPrompt });
  messages.push({ role: "user", content: text });
  const mlxContent = await _tryMlxFallback(ctx, messages, tag);
  if (mlxContent !== null) return mlxContent;
  const ollamaContent = await _tryOllamaFallback(text, messages, tag);
  if (ollamaContent !== null) return ollamaContent;
  return null;
}

/**
 * Shared AI dispatch tail for seg2 (runtimeAiProcessor) + seg3 (router AI
 * processor) — dedup (AME C191). guard → localAiFallback → chatWithAI →
 * response/error tail, identical in both. tag=null emits the legacy seg2
 * "not configured" STRING; tag="router" emits seg3's {success:false,error}
 * OBJECT — shapes preserved verbatim (see C179 originals).
 */
async function dispatchAi(ctx, text, systemPrompt, aiCreds, tag) {
  const { apiKey, resolvedProvider, resolvedModel } = aiCreds;
  if (!resolvedProvider || !apiKey || !resolvedModel) {
    const localContent = await localAiFallback(ctx, text, systemPrompt, tag);
    if (localContent !== null) return localContent;
    return tag
      ? { success: false, error: "No API/provider/model configured" }
      : "No API/provider/model configured";
  }
  const result = await ctx.chatWithAI(text, apiKey, resolvedModel, systemPrompt, resolvedProvider);
  return result.response || result.error || "No response";
}

module.exports = { resolveAiCredentials, localAiFallback, dispatchAi };
