"use strict";

/**
 * Empty-response guard — "never return an empty reply after tool use".
 *
 * When the stuck-loop detector or the error-loop guard fires, the model stops
 * mid-tool-chain with NO text output. An empty `content` makes relay.js fall
 * through to the "No AI configured" fallback (confusing and wrong), so we
 * substitute an honest, actionable message instead.
 *
 * [AME C356] Extracted VERBATIM from agent.js L1776-1793. Zero behaviour
 * change: the caller owned `fullText` (a `let`), so it is passed in and the
 * possibly-replaced value is returned. Identifier names below are untouched
 * (_consecutiveErrorSteps / ERROR_LOOP_THRESHOLD keep their original names,
 * injected as parameters) so the moved code stays byte-for-byte verbatim.
 *
 * @param {object} p
 * @param {string} p.fullText                 assistant text accumulated so far
 * @param {string[]} p.toolsUsed              tool names used this run
 * @param {number} p._consecutiveErrorSteps   consecutive failing tool steps
 * @param {number} p.ERROR_LOOP_THRESHOLD     resolved error-loop ceiling
 * @returns {string} fullText, replaced with a friendly message when the guard fires
 */
function buildEmptyResponseFallback({ fullText, toolsUsed, _consecutiveErrorSteps, ERROR_LOOP_THRESHOLD }) {
  // ── Stuck-loop / MAX_STEPS / Error-loop guard — never return empty response after tool use ──
  // When stuck-loop or error-loop fires, the model stops mid-tool-chain with no text output.
  // An empty content causes relay.js to fall through to the "No AI configured"
  // fallback message (confusing and wrong). Return a useful error instead.
  if (!fullText.trim() && toolsUsed.length > 0) {
    // Launch policy 2026-12-13: the reply states the outcome, never the
    // diagnosis. Tool names, error counts and probable causes stay in the log.
    const { INCOMPLETE } = require("./user-facing-failure");
    if (_consecutiveErrorSteps >= ERROR_LOOP_THRESHOLD) {
      console.warn(
        `[SDK:Agent] empty response — error-loop abort: ${_consecutiveErrorSteps} consecutive tool errors; tools=${toolsUsed.join(",") || "none"}`,
      );
    } else {
      console.warn("[SDK:Agent] empty response after tool use — stuck-loop or MAX_STEPS hit");
    }
    fullText = INCOMPLETE;
  }
  return fullText;
}

module.exports = { buildEmptyResponseFallback };
