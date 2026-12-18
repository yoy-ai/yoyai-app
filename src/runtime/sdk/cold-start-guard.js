"use strict";
/**
 * cold-start-guard.js — COLD-START EMPTY COMPLETION GUARD
 *
 * Extracted verbatim from src/runtime/sdk/agent.js (AME C331).
 * No behaviour change: same predicate order, same log text, same sentinel string.
 *
 * WHY THIS EXISTS (original comment preserved):
 * A provider can return a CLEAN but EMPTY completion on the very first HTTP call
 * after process restart (cold connection / API warm-up). This is neither an error
 * (no _streamError) nor tool-related (no toolsUsed), so it fell through every
 * prior guard and returned content:"" → dead bubble on desktop, Telegram AND Chat
 * Link. Detect a degenerate zero-token completion and route it into the existing
 * cascade retry instead of shipping empty text.
 *
 * CONTRACT: the sentinel message prefix "empty_completion_cold_start" is matched
 * by a regex in agent.js's outer catch (isRetryableProviderError branch). Do NOT
 * reword it — that would silently disable the cascade.
 */

/**
 * Pure predicate: is this a degenerate zero-token completion worth cascading?
 *
 * @returns {boolean} true when the completion was clean but empty AND providers remain
 */
function isEmptyCompletion({
  _streamCompletedCleanly,
  _streamError,
  toolsUsed,
  _fullTextIsError,
  fullText,
  _cascadeAttempt,
  MAX_CASCADE_ATTEMPTS,
}) {
  return (
    _streamCompletedCleanly && // stream drained without error/throw
    !_streamError && // no captured stream error
    !toolsUsed.length && // no tools ran (media tools have empty text legitimately)
    !_fullTextIsError && // not a friendly error stub
    !fullText.trim() && // zero actual text
    _cascadeAttempt < MAX_CASCADE_ATTEMPTS // still have providers to try
  );
}

/**
 * Warn + emit failover hint + throw the retryable sentinel so the outer catch
 * cascades to the next provider/key. Log order and text are byte-identical to
 * the pre-extraction inline block.
 *
 * @throws {Error} always, when called
 */
function raiseColdStartEmptyCompletion({ ctx, selected, provider, modelName }) {
  const _failedLabel = selected?.label || `${provider}/${modelName}`;
  console.warn(`[SDK:Agent] ⚡ Empty completion (cold start) from ${_failedLabel} — retrying next provider`);
  if (typeof ctx.onFailoverHint === "function") {
    try {
      ctx.onFailoverHint(_failedLabel, "fallback AI");
    } catch (e) {
      // [LaneB 2026-11-09] the sentinel throw below drives provider
      // failover; a broken hint callback must not mask WHY failover fired.
      // Non-throwing warn (fail-open, cascade to next provider unchanged).
      console.warn("[SDK:Agent] ⚠️ onFailoverHint callback threw:", e && e.message);
    }
  }
  // Throw a retryable sentinel so the outer catch cascades to the next key.
  throw new Error("empty_completion_cold_start: provider returned zero tokens");
}

module.exports = { isEmptyCompletion, raiseColdStartEmptyCompletion };
