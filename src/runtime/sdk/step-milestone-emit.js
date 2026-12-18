/**
 * Step milestone build + per-step telemetry emission.
 * Extracted VERBATIM from agent.js L1207-1226 [AME C384] - zero behaviour change.
 *
 * Contract preserved exactly:
 *  - buildMilestone() failure is swallowed (debug-only warn when global.YOY_DEBUG),
 *    and nothing is pushed to the milestones array in that case.
 *  - The require stays INSIDE the try, so a load failure is contained as before.
 *  - onStep is optional; when present it receives a byte-identical payload.
 *  - The milestone handle never escapes (agent.js had 0 external refs to it).
 *
 * Parameter names deliberately mirror the original locals so the body is unmodified.
 */
"use strict";

/**
 * @param {object}   p
 * @param {object}   p.step        AI SDK step object (stepNumber/finishReason/toolCalls...)
 * @param {string[]} p.stepTools   tool names for this step
 * @param {number}   p.tok         step.usage.totalTokens (0 when absent)
 * @param {number}   p.t0          request start timestamp (ms)
 * @param {Array}    p._milestones agent-owned milestone accumulator
 * @param {Function} [p.onStep]    optional per-step callback
 * @returns {object|null} the milestone, or null when the build failed
 */
function emitStepMilestone({ step, stepTools, tok, t0, _milestones, onStep }) {
  // [P2 過程可見度] step = 天然里程碑段（零探測成本）；payload 向後相容（舊欄位原封）
  let _ms = null;
  try {
    const { buildMilestone } = require("./task-summary-card");
    _ms = buildMilestone(
      { stepNumber: step.stepNumber, toolsUsed: stepTools, finishReason: step.finishReason, tokens: tok },
      Date.now() - t0,
    );
    _milestones.push(_ms);
  } catch (e) {
    if (global.YOY_DEBUG) console.warn("[milestone] skipped:", e.message);
  }
  if (onStep)
    onStep({
      stepNumber: step.stepNumber,
      toolsUsed: stepTools,
      finishReason: step.finishReason,
      tokens: tok,
      milestone: _ms, // [P2] renderer 時間線直接可用
    });

  return _ms;
}

module.exports = { emitStepMilestone };
