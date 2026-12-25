/**
 * YOY SDK Runtime — Error-spiral guard (nudge-before-abort)
 *
 * [AME C348] Extracted VERBATIM from agent.js L1102-1146 (zero behaviour change).
 *
 * ── B5-FIX: Error loop early abort ───────────────────────────────────
 * If 5+ consecutive steps all had tool calls with only errors (ENOENT,
 * Unknown tool, blocked, etc.), the model is in an unrecoverable error
 * spiral. Abort early — don't burn the full 10-minute budget.
 * ── F-03 NUDGE-BEFORE-ABORT (OSWorld benchmark→production promotion 2026-10-24) ──
 * OSWorld full-369 failure mining: the #1 real-capability loss was the
 * agent repeating a failing action until the step budget burned out
 * (e.g. clicking the same dead coordinates 50×, same dialog 3×).
 * Production already aborted the loop, but abort ≠ help — the model
 * was never TOLD it was spiralling. Nudge at half-threshold with an
 * explicit strategy-change instruction; abort only if nudges fail.
 *
 * CONTRACT — this module is a PURE decision function. It owns NO state and
 * pushes NOTHING. The two former closure mutations stay in the caller:
 *   _errorNudgesSent = decision.nudgesSent;              // counter still agent-owned
 *   if (decision.message) try { allMessages.push(decision.message); … } catch {}
 * The hard stop (`return true`) also stays in the caller, so `stopWhen`
 * semantics — and the nudge-BEFORE-abort ordering — are unchanged.
 */
"use strict";

/**
 * Decide what the error-spiral guard should do for the current step.
 *
 * @param {object} p
 * @param {number} p._consecutiveErrorSteps  current consecutive all-error streak
 * @param {number} p._errorNudgesSent        nudges already sent this turn (cap 2)
 * @param {number} p.ERROR_LOOP_THRESHOLD    hard abort threshold
 * @returns {{nudgesSent:number, message:?object, logLine:?string, abort:boolean, abortLog:?string}}
 */
function checkErrorSpiral({ _consecutiveErrorSteps, _errorNudgesSent, ERROR_LOOP_THRESHOLD }) {
  const decision = {
    nudgesSent: _errorNudgesSent,
    message: null,
    logLine: null,
    abort: false,
    abortLog: null,
  };

  if (
    _consecutiveErrorSteps >= Math.max(2, Math.floor(ERROR_LOOP_THRESHOLD / 2)) &&
    _consecutiveErrorSteps < ERROR_LOOP_THRESHOLD
  ) {
    if (_errorNudgesSent < 2) {
      _errorNudgesSent++;
      decision.nudgesSent = _errorNudgesSent;
      decision.message = {
        role: "user",
        content:
          "[SYSTEM STRATEGY NUDGE " +
          _errorNudgesSent +
          "/2] Your last " +
          _consecutiveErrorSteps +
          " steps all failed with the SAME error signature. Repeating the same call will keep failing. Do this instead: (1) use a completely different tool or approach, (2) or a different path/target, (3) or report clearly what you cannot do and why. Change strategy NOW.",
      };
      decision.logLine =
        "[SDK:Agent] 🔄 Error-spiral nudge " +
        _errorNudgesSent +
        "/2 at " +
        _consecutiveErrorSteps +
        " consecutive error steps — injected strategy-change instruction.";
    }
  }
  // [2026-12-24 ROOT FIX — Boss directive] Never self-abort the turn. Reaching
  // ERROR_LOOP_THRESHOLD used to set abort=true and kill the run ("Aborting early
  // to save tokens"). Boss: the run must only stop when the LM stops or the user
  // stops it — hard-coded stops deliver the "I stopped part-way…" message.
  // At the threshold we send ONE escalation nudge (nudge #3) and keep stepping;
  // identical failing calls are already blocked by the repeat-guard.
  if (_consecutiveErrorSteps >= ERROR_LOOP_THRESHOLD && _errorNudgesSent < 3) {
    decision.nudgesSent = _errorNudgesSent + 1;
    decision.message = {
      role: "user",
      content:
        "[SYSTEM STRATEGY ESCALATION 3/3] " +
        _consecutiveErrorSteps +
        " consecutive steps have all failed. Repeating this will not work. Stop the current approach " +
        "completely: pick a different tool/path, or tell the user plainly what is blocking and what you tried.",
    };
    decision.logLine =
      "[SDK:Agent] 🔄 Error-spiral escalation " +
      decision.nudgesSent +
      "/3 at " +
      _consecutiveErrorSteps +
      " consecutive error steps (no abort — Boss 2026-12-24).";
  }

  return decision;
}

module.exports = { checkErrorSpiral };
