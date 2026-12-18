"use strict";
/**
 * RetryError / transient-network recovery -- graceful partial delivery.
 *
 * [AME C338] Extracted VERBATIM from agent.js L2300-2331 (zero behaviour change).
 *
 * `isRetryExhausted` classifies a thrown error as transient network exhaustion
 * (SDK maxRetries:3 -> RetryError / APICallError / ECONNRESET / EPIPE / fetch failed).
 * `buildGracefulNetworkResponse` returns the exact same response object the inline
 * block returned, with the byte-identical user-facing message.
 *
 * Contract is byte-for-byte identical to the previous inline block:
 *   RetryError / APICallError / transient pattern  -> true
 *   fullText non-empty -> partial text + connection-dropped suffix
 *   fullText empty     -> temporary-network-issue message
 * The caller keeps ownership of clearTimeout(_taskTimeoutHandle) + logger.warn
 * ordering, so the log sequence is unchanged.
 */

function isRetryExhausted(e) {
  return (
    e.name === "RetryError" ||
    e.name === "APICallError" ||
    /retry.*exhaust|too many retries|maxRetries|ECONNRESET|EPIPE|socket hang up|network.*error|fetch failed/i.test(
      e.message || String(e),
    )
  );
}

function buildGracefulNetworkResponse({ toolsUsed, fullText, provider, modelName, thinkText }) {
  const _partial = fullText || "";
  const _graceMsg =
    _partial.length > 0
      ? _partial +
        "\n\n⚠️ *Network connection dropped after several retries.* Your message was mostly processed — the partial response above is safe. You can ask me to continue, or try again in a moment. I won't lose this thread.*"
      : "⚠️ *I hit a temporary network issue connecting to the AI provider (it dropped the connection after several retries). Your conversation is intact — just send your message again and I'll pick it right up.*";
  return {
    content: _graceMsg,
    provider,
    model: modelName,
    toolsUsed,
    thinking: thinkText,
    attachments: [],
  };
}

module.exports = { isRetryExhausted, buildGracefulNetworkResponse };
