/**
 * Inline-think model wrap — [AME Cycle 301] extracted from agent.js §6.
 * ─────────────────────────────────────────────────────────────────────────────
 * Wraps the language model with extractReasoningMiddleware for providers that
 * emit <think>...</think> INLINE in the message body (DeepSeek R1, QwQ, ZAI,
 * Mistral, MiniMax, think-enabled qwen-coding). The middleware strips those
 * tags and surfaces them as reasoning-delta chunks — same shape as Claude
 * native thinking. Anthropic, Google, and Ollama-think use native
 * providerOptions — no wrapper needed (they are absent from the predicate).
 *
 * Factory pattern per C237/C239 precedent: ALL inputs are passed as params;
 * zero `this` dependencies, zero agent state reads, log line byte-identical.
 */
const { wrapLanguageModel, extractReasoningMiddleware } = require("ai");

/**
 * Models that output <think>...</think> inline — need extractReasoningMiddleware.
 * Predicate preserved verbatim from agent.js §6 (pre-C301).
 */
function isInlineThinkProvider(provider, modelName, thinkDepth) {
  return (
    (provider === "deepseek" && /r1/i.test(modelName || "")) ||
    (provider === "groq" && /qwq|deepseek.r1/i.test(modelName || "")) ||
    provider === "zai" ||
    provider === "zai-coding" ||
    provider === "mistral" ||
    provider === "minimax" ||
    (provider === "qwen-coding" && thinkDepth > 0) ||
    (provider === "qwen-coding-cn" && thinkDepth > 0)
  );
}

/**
 * Wrap model for non-native reasoning providers (DeepSeek R1, QwQ).
 * Returns the wrapped model when the provider is an inline-think emitter,
 * otherwise returns the original model untouched.
 */
function wrapInlineThinkModel({ model, provider, modelName, thinkDepth, logger }) {
  if (!isInlineThinkProvider(provider, modelName, thinkDepth)) return model;
  const wrapped = wrapLanguageModel({
    model,
    middleware: extractReasoningMiddleware({ tagName: "think" }),
  });
  if (logger && logger.debug) {
    logger.debug(`[SDK:Agent] extractReasoningMiddleware applied for ${provider}/${modelName}`);
  }
  return wrapped;
}

module.exports = { wrapInlineThinkModel };
