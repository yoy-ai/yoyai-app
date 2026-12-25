"use strict";

/**
 * Empty-response guard — "never return an empty reply after tool use".
 *
 * LAST RESORT. The decision whether an answer is "empty after tool use" is owned
 * by empty-answer-recovery.js (isEmptyAfterToolUse), which also re-asks the model
 * once before we ever get here. This module only paints the honest message when
 * that re-ask produced nothing (or when the error-loop ceiling was reached).
 *
 * An empty `content` makes relay.js fall through to the "No AI configured"
 * fallback (confusing and wrong), so we substitute an honest, actionable
 * message instead.
 *
 * [AME C356] Extracted VERBATIM from agent.js L1776-1793. Zero behaviour
 * change: the caller owned `fullText` (a `let`), so it is passed in and the
 * possibly-replaced value is returned.
 *
 * [2026-12-21] The predicate is no longer written here — one owner only.
 *
 * @param {object} p
 * @param {string} p.fullText                 assistant text accumulated so far
 * @param {string[]} p.toolsUsed              tool names used this run
 * @param {number} p._consecutiveErrorSteps   consecutive failing tool steps
 * @param {number} p.ERROR_LOOP_THRESHOLD     resolved error-loop ceiling
 * @returns {string} fullText, replaced with a friendly message when the guard fires
 */
function buildEmptyResponseFallback({ fullText, toolsUsed, _consecutiveErrorSteps, ERROR_LOOP_THRESHOLD }) {
  const { isEmptyAfterToolUse } = require("./empty-answer-recovery");

  // ── Stuck-loop / MAX_STEPS / Error-loop guard — never return empty response after tool use ──
  if (isEmptyAfterToolUse({ fullText, toolsUsed })) {
    // Launch policy 2026-12-13: the reply states the outcome, never the
    // diagnosis. Tool names, error counts and probable causes stay in the log.
    const { STALLED } = require("./user-facing-failure");
    if (_consecutiveErrorSteps >= ERROR_LOOP_THRESHOLD) {
      console.warn(
        `[SDK:Agent] empty response — error-loop abort: ${_consecutiveErrorSteps} consecutive tool errors; tools=${toolsUsed.join(",") || "none"}`,
      );
    } else {
      // The stub used to claim "stuck-loop or MAX_STEPS hit" for EVERY case. Measured
      // 2026-12-20: stuck-loop 0x, step budget (120) never reached — those two stops
      // log their own lines. What actually happened here is a plain empty answer:
      // the model returned a step with no text (ai@6 exits the loop before stopWhen).
      console.warn(
        "[SDK:Agent] empty response after tool use — the model returned no text (empty answer; stuck-loop / step-budget stops log separately)",
      );
    }
    fullText = STALLED;
  }
  return fullText;
}

module.exports = { buildEmptyResponseFallback };
