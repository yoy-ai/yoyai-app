"use strict";

/**
 * empty-answer-recovery.js — [root-fix 2026-12-21] the ONE owner of the
 * "the model answered a tool result with nothing at all" decision + nudge.
 *
 * WHY THIS EXISTS (measured, not guessed):
 *   ai@6 streamText ends its step loop when a step carries NO tool calls:
 *     do { … } while (
 *       (clientToolCalls.length > 0 && clientToolOutputs.length === clientToolCalls.length)
 *       && !await isStopConditionMet({ stopConditions, steps })
 *     );
 *   The first clause short-circuits: with zero tool calls the loop exits and
 *   `stopWhen` is NEVER consulted. So when the model answers a tool result
 *   with a reasoning-only step (no text, no tool call), the whole recovery
 *   ladder (narration / dangling lead-in / completion gate / stuck-loop nudge)
 *   never runs, `fullText` stays empty, and the empty-response guard paints
 *   the canned STALLED line.
 *
 *   Measured on 2026-12-20 (main.log.1): 4× on deepseek-flash, completion
 *   224–369 tok, prompt 58K–199K, 1–3 steps, "Stuck loop detected" 0×,
 *   step budget (120) never reached. The guard's own log line ("stuck-loop or
 *   MAX_STEPS hit") was therefore a false diagnosis of a plain empty answer.
 *
 * FIX CONTRACT: when a run ended with tools used, no text, no stream error,
 * no abort and the error-loop threshold was NOT reached, re-ask the model
 * ONCE with the nudge below instead of dying on the canned line.
 * Safe by construction: the tools already ran; their results are in the
 * transcript the model sees on the re-ask.
 */

/** Bounded: one re-ask per run. Never a loop. */
const EMPTY_ANSWER_RECOVERY_MAX = 1;

/**
 * The single owner of the "empty answer after tool use" predicate.
 * Both this module's recovery decision and the fallback message painter
 * (empty-response-guard.js) ask THIS — one definition, so the two can never
 * drift apart (the 2026-12-21 audit found the same condition written twice).
 * Tolerates a null/undefined fullText, which the old inline check did not.
 *
 * @param {object} p
 * @param {string} p.fullText    accumulated assistant text
 * @param {string[]} p.toolsUsed tool names used this run
 * @returns {boolean}
 */
function isEmptyAfterToolUse({ fullText, toolsUsed }) {
  if (String(fullText == null ? "" : fullText).trim()) return false;
  return Array.isArray(toolsUsed) && toolsUsed.length > 0;
}

/**
 * True only for the exact "model returned nothing after tool use" case.
 * Every known real stop reason (stream error, abort, error-loop) returns
 * false — those have their own honest paths and must not be re-asked.
 *
 * @param {object} p
 * @param {string} p.fullText               accumulated assistant text
 * @param {string[]} p.toolsUsed            tool names used this run
 * @param {*} p.streamError                 truthy when the stream errored
 * @param {boolean} p.aborted               true when the run was aborted
 * @param {number} p.consecutiveErrorSteps  consecutive failing tool steps
 * @param {number} p.errorLoopThreshold     error-loop ceiling
 * @returns {boolean}
 */
function shouldRecoverEmptyAnswer({
  fullText,
  toolsUsed,
  streamError,
  aborted,
  consecutiveErrorSteps,
  errorLoopThreshold,
}) {
  if (!isEmptyAfterToolUse({ fullText, toolsUsed })) return false;
  if (streamError) return false;
  if (aborted) return false;
  const threshold = Number.isFinite(errorLoopThreshold) ? errorLoopThreshold : Infinity;
  if (Number(consecutiveErrorSteps || 0) >= threshold) return false;
  return true;
}

/** The system nudge pushed once before the re-ask. */
function recoveryNudge() {
  return (
    "[Harness] Your previous response was empty — no text and no tool call. " +
    "The tool results above are already in this conversation. " +
    "Write the answer to the user NOW from those results, as normal text. Do not call a tool."
  );
}

module.exports = {
  EMPTY_ANSWER_RECOVERY_MAX,
  isEmptyAfterToolUse,
  shouldRecoverEmptyAnswer,
  recoveryNudge,
};
