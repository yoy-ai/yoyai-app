"use strict";
/**
 * run-inner-stop-when.js — [AME u264 seam-10] the stopWhen island.
 *
 * Lifted verbatim from src/runtime/sdk/agent-run-inner.js (L529-L720, 192L).
 * Quantified by u264-closure-bundle.cjs + u264-seam10-live-probe.cjs (acorn scope analysis):
 *   free = 13 (excluding globals console/require), classified THREE ways:
 *
 *   (a) immutable  (0 write sites anywhere)          -> plain destructure, names identical
 *       logger, allMessages, ERROR_LOOP_THRESHOLD, MAX_AUTO_CONTINUE, checkErrorSpiral, detectStuckLoop
 *   (b) live read  (host writes them OUTSIDE this zone) -> GETTER ONLY on _st
 *       maxSteps, _consecutiveErrorSteps, _taskAbort
 *       A plain destructure would freeze them at factory-call time: _taskAbort would stay
 *       null so the stop-button would be undetectable, and _consecutiveErrorSteps would
 *       stay 0 so the error-spiral detector would be dead — with tests still green.
 *   (c) write-back (written INSIDE this zone)          -> GETTER+SETTER on _st
 *       _abortStopLogged, _autoContinueCount, _errorNudgesSent, _stuckLoopNudgesSent
 *       Private copies would reset every step: the P3-138 abort-storm guard would re-log
 *       forever and MAX_AUTO_CONTINUE would be unreachable.
 *
 * Use:
 *   stopWhen: _swf.makeStopWhen({
 *     logger, allMessages, ERROR_LOOP_THRESHOLD, MAX_AUTO_CONTINUE,
 *     checkErrorSpiral, detectStuckLoop, _st,
 *   })
 *
 * The inline requires travel with the zone ON PURPOSE (no new seam import).
 *
 * [AME u264 seam-10b 2026-11-18] Internal split, debt/cc45-run-inner-stop-when:
 * the returned arrow carried one 220-line body (cognitive complexity 45, sonarjs
 * limit 30). The four guard families below are now module-level single owners —
 * _abortGuardDecision (P3-138/P3-146/P3-179, sharing _logAbortStopOnce),
 * _errorSpiralDecision, _stuckLoopDecision, _cleanStopDecision — and the arrow
 * is a sequencer. Guard order, log lines, one-shot flags and every _st write-back
 * are preserved verbatim; helpers read _st at call time, so the (b)/(c) live-read
 * contract above is untouched. No seam contract, ctx shape or stopWhen return
 * contract changed.
 */

// ── single owner: the one-shot abort-stop log shared by all three abort guards ──
// P3-138/P3-146/P3-179 each used to inline `if (!_st._abortStopLogged) { flag;
// logger.warn(...) }` — same mechanism three times. One owner now; the first
// guard to fire explains the short turn, the others stay silent by design.
function _logAbortStopOnce(_st, logger, line) {
  if (_st._abortStopLogged) return;
  _st._abortStopLogged = true;
  logger.warn(line);
}

// ── single owner: the three abort guards (evaluated in this exact order) ──
// Returns true when the run must stop because tool calls can no longer execute.
function _abortGuardDecision({ _st, logger, steps, _gateSignal }) {
  const gate = require("./abort-gate");

  // ── [P3-138 2026-10-31] ABORT STORM GUARD ──────────────────────────
  // Once this run's controller is aborted, the master gate blocks every
  // tool call, so the next step can only emit blocked calls: model
  // round-trips and failure-log rows that cannot change the outcome
  // (fleet: 36 rows in 12 h, up to 11 blocked calls / 90 s in one turn).
  // Stop stepping and let the caller deliver the honest result. The
  // pre-step cascade path (#960, runtime abort with NO work yet) never
  // reaches stopWhen, so TTFT failover is untouched.
  // [P3-139 2026-10-31] Ask about THIS run's controller, never the shared
  // slot `this._activeAbortController`. The slot does not survive the
  // abort it is supposed to describe:
  //   • scoped-abort.abortRun() aborts the controller and then sets the
  //     slot to null (scoped-abort.js:102) — the guard then read null and
  //     could never fire for the exact class it was built for;
  //   • _runInner() nulls the slot again at every run start (agent.js:793)
  //     and _activeAbortController is overwritten by whichever topic started
  //     last, so with two concurrent runs it names the OTHER run's state.
  // `_taskAbort` is created per run (line 1261) and is the same signal the
  // master gate blocks on, so this is the only correct source of truth.
  if (gate.isRunAborted(_st._taskAbort)) {
    const _sig = _st._taskAbort && _st._taskAbort.signal;
    const _r = gate.abortReasonText(_sig && _sig.reason);
    _logAbortStopOnce(
      _st,
      logger,
      `[SDK:Agent] [P3-138] Run aborted (${_r || "unknown"}) — stopping after ${steps.length} step(s) instead of stepping into blocked tool calls`,
    );
    return true;
  }

  // ── [P3-146 2026-11-01] GATE-SHUT GUARD ────────────────────────
  // The master gate does not block on _taskAbort — it blocks on the
  // ToolExecutor slot `_abortSignal` (tool-executor.js master abort
  // gate). Those two can disagree: a concurrent/earlier run overwrites
  // the slot, and `abortRun()` aborts whichever controller is in
  // `_activeAbortController` at that instant. The live result is a run
  // that can never execute a tool yet keeps stepping — mini1 GraceRoy
  // 2026-10-31T21:01:28Z aborted with `autoloop-iteration-timeout`, then
  // that same pm-l10n-11lang run made 11 blocked calls over 82 s
  // (21:01:31Z→21:02:50Z) and logged ZERO P3-138 stop lines, because
  // its own controller was not the one aborted. Ask the gate itself.
  if (gate.isSignalAborted(_gateSignal)) {
    const _r = gate.abortReasonText(_gateSignal.reason);
    _logAbortStopOnce(
      _st,
      logger,
      `[SDK:Agent] [P3-146] Tool gate is shut (${_r || "unknown"}) — stopping after ${steps.length} step(s) instead of stepping into blocked tool calls`,
    );
    return true;
  }

  // ── [P3-179 2026-11-01] GATE-BLOCKED STEP GUARD ─────────────────
  // The two guards above read signal objects, and those can name a
  // healthy run while the gate blocked: the master gate consults ONE
  // shared slot on the executor, so the run that wrote it last decides
  // whose abort it reports. Mini2 Fay 2026-11-01 12:47:23Z→12:47:40Z is
  // the live proof — five gate-blocked calls (fay-start.log:
  // `ABORT GATE: ... blocked — reason=smart_merge`) in 17 s with ZERO
  // P3-138/P3-146 stop lines. The step's own tool results cannot lie, so
  // once a step comes back gate-blocked the run stops here instead of
  // spending model round-trips and failure-log rows on calls that
  // cannot execute.
  if (gate.stepHitAbortGate(steps[steps.length - 1])) {
    _logAbortStopOnce(
      _st,
      logger,
      `[SDK:Agent] [P3-179] Step ${steps.length} came back from the abort gate — stopping instead of stepping into more blocked tool calls`,
    );
    return true;
  }

  return false;
}

// ── single owner: the error-spiral nudge/abort decision ──
// Returns true only for the hard abort; the nudge path is fire-and-forget
// (a failed nudge push must never break the turn).
function _errorSpiralDecision({ _st, logger, allMessages, ERROR_LOOP_THRESHOLD, checkErrorSpiral }) {
  // ── B5-FIX / F-03 error-spiral guard (extracted → ./error-spiral-guard.js [AME C348]) ─
  // Nudge text, abort log and the half/full threshold test live in the module.
  // This caller keeps what must stay agent-owned: the send counter (state),
  // allMessages.push (closure) and the hard `return true` (stopWhen contract).
  const _espiral = checkErrorSpiral({
    _consecutiveErrorSteps: _st._consecutiveErrorSteps,
    _errorNudgesSent: _st._errorNudgesSent,
    ERROR_LOOP_THRESHOLD,
  });
  if (_espiral.message) {
    _st._errorNudgesSent = _espiral.nudgesSent;
    try {
      allMessages.push(_espiral.message);
      console.warn(_espiral.logLine);
    } catch (_) {
      /* nudge must never break the turn */
    }
  }
  if (_espiral.abort) {
    console.warn(_espiral.abortLog);
    return true;
  }
  return false;
}

// ── single owner: the stuck-loop nudge/stop decision ──
// Returns false when a nudge was sent (keep stepping), true when the nudges
// are exhausted (stop this run), null when no repeat was detected (fall through).
function _stuckLoopDecision({ _st, logger, allMessages, steps, detectStuckLoop }) {
  // ── Stuck-loop detection (extracted → ./stuck-loop-detector.js [AME C332]) ─
  // [2026-10-29 Boss directive] A repeat is NOT a reason to terminate the
  // user's task. Nudge the model to change strategy and keep going; only
  // give up after the nudges are exhausted (bounded +2 steps per run).
  if (!detectStuckLoop({ steps, logger })) return null;
  if (_st._stuckLoopNudgesSent < 2) {
    _st._stuckLoopNudgesSent++;
    console.warn(
      `[SDK:Agent] Stuck loop — same tool+args 3× in a row. Nudging to change strategy (${_st._stuckLoopNudgesSent}/2) instead of stopping.`,
    );
    try {
      allMessages.push({
        role: "system",
        content:
          "[Harness] You have called the same tool with identical arguments three times in a row. " +
          "Repeating it will not produce a different result. Change approach NOW: " +
          "inspect why the previous call failed (read the error text), then use a different " +
          "tool, different arguments, or ask for the missing input. Do not repeat the same call again.",
      });
    } catch (e) {
      logger.debug(`[SDK:Agent] stuck-loop nudge push failed: ${e && e.message}`);
    }
    return false;
  }
  // [2026-12-24 ROOT FIX — Boss directive] Never self-stop the run. The old
  // behaviour stopped the turn after 2 nudges ("Stuck loop persisted…"), which
  // killed legitimate repeat work (polling a status, re-running the same fast
  // command) and delivered the turn as "I stopped part-way…". Identical FAILING
  // calls are already blocked in-process by the repeat-guard, and the model can
  // still stop itself. Here we only log (once) and keep stepping.
  if (!_st._stuckLoopExhaustedLogged) {
    _st._stuckLoopExhaustedLogged = true;
    console.warn(
      "[SDK:Agent] Stuck loop persisted after 2 nudges — continuing (Boss 2026-12-24: never self-stop; the repeat-guard blocks identical failing calls, the model decides).",
    );
  }
  return false;
}

// ── single owner: the text-only clean-stop family ──
// Post-tool narration, dangling lead-in and completion gate all gate on the
// same base triple (noTools && hasContent && cleanStop) — one owner now.
// Returns "continue" when an auto-continue nudge was pushed/logged (keep
// stepping), "stop" when the family's own rule ends the run, "pass" when the
// base triple does not hold (caller falls through to its own final rule).
function _cleanStopDecision({
  steps,
  last,
  noTools,
  hasContent,
  cleanStop,
  _st,
  logger,
  allMessages,
  MAX_AUTO_CONTINUE,
}) {
  // ── Post-Tool Narration Detection ────────────────────────────────
  // GLM-5.2 quirk: after running tools (e.g. create_document), the model
  // sometimes emits a SHORT narration ("Now I have the complete picture...")
  // and emits finishReason="stop" WITHOUT delivering the full response.
  // Fix: if the previous step had tool calls and this text is short, it's
  // narration — don't exit. Let the model continue to deliver its full answer.
  // [AME C357] body extracted verbatim to ./post-tool-narration.js
  if (noTools && hasContent && cleanStop && steps.length >= 2) {
    const { detectPostToolNarration } = require("./post-tool-narration");
    if (detectPostToolNarration({ steps, last })) {
      return "continue";
    }
  }

  // ── AUTO-CONTINUE #2: dangling lead-in ───────────────────────────
  // [AME C339] extracted verbatim to ./dangling-lead-in.js
  if (noTools && hasContent && cleanStop) {
    const { detectDanglingLeadIn } = require("./dangling-lead-in");
    const _danglingLeadIn = detectDanglingLeadIn(last.text);
    if (_danglingLeadIn && _st._autoContinueCount < MAX_AUTO_CONTINUE) {
      _st._autoContinueCount++;
      console.warn(
        `[SDK:Agent] Dangling lead-in detected — auto-continuing (pass ${_st._autoContinueCount}/${MAX_AUTO_CONTINUE})`,
      );
      return "continue";
    }
  }

  // ── AUTO-CONTINUE #3: completion gate (Boss directive 2026-10-29) ──
  // A text-only clean stop used to end the run even when the task was
  // still unfinished — that is the "agent goes quiet and waits for
  // someone to type continue" bug, seen on every model (DeepSeek era
  // and GLM era alike). The gate asks the only question that matters:
  // did the model actually declare the work done? If not, keep going
  // and demand an explicit TASK COMPLETE. Extraction: ./completion-gate.js
  if (noTools && hasContent && cleanStop) {
    const { planCompletionGate } = require("./completion-gate");
    const _gate = planCompletionGate({
      steps,
      autoContinueCount: _st._autoContinueCount,
      maxAutoContinue: MAX_AUTO_CONTINUE,
    });
    if (_gate) {
      _st._autoContinueCount = _gate.count;
      console.warn(_gate.log);
      try {
        allMessages.push({ role: "system", content: _gate.nudge });
      } catch (e) {
        logger.debug(`[SDK:Agent] completion-gate nudge push failed: ${e && e.message}`);
      }
      return "continue";
    }
    return "stop";
  }

  return "pass";
}

function makeStopWhen(ctx) {
  const { logger, allMessages, ERROR_LOOP_THRESHOLD, MAX_AUTO_CONTINUE, checkErrorSpiral, detectStuckLoop, _st } = ctx;

  return ({ steps }) => {
    // Absolute safety net — tier-based ceiling (30/60/Infinity)
    if (steps.length >= _st.maxSteps) {
      // [w1130b] attribute a ceiling stop to the per-turn budget only when the cap actually bound
      if (_st._stepBudgetCapped) _st._stoppedByStepBudget = true;
      return true;
    }

    // ── Abort guards [P3-138 / P3-146 / P3-179] → _abortGuardDecision ──
    // The gate signal must be read HERE: `this` is the agent instance via
    // the arrow's lexical binding, and the accessor check must never throw
    // on an older/foreign executor (P3-146 pin).
    // [win-sync w1130c] `this` here is the MODULE exports object (seam-10 moved this arrow to module scope),
    // so `this.toolExecutor` was always undefined and P3-146 had been silently dead. The executor is passed
    // in ctx instead — one stable reference, assigned once in the agent constructor.
    const _gateSignal =
      ctx.toolExecutor && typeof ctx.toolExecutor.getAbortSignal === "function"
        ? ctx.toolExecutor.getAbortSignal()
        : null;
    if (_abortGuardDecision({ _st, logger, steps, _gateSignal })) return true;

    // ── Error-spiral nudge/abort → _errorSpiralDecision ──
    if (_errorSpiralDecision({ _st, logger, allMessages, ERROR_LOOP_THRESHOLD, checkErrorSpiral })) return true;

    // ── Stuck-loop nudge/stop → _stuckLoopDecision ──
    const _stuck = _stuckLoopDecision({ _st, logger, allMessages, steps, detectStuckLoop });
    if (_stuck !== null) return _stuck;

    // ── Natural clean stop ───────────────────────────────────────────────
    // Only exit when the model finished with a real text response.
    // Never stop mid-tool-call — that produces silence (the bug we fixed).
    const last = steps[steps.length - 1];
    if (!last) return false;
    const noTools = !last.toolCalls?.length;
    const hasContent = (last.text?.trim().length || 0) > 20;
    const cleanStop = last.finishReason === "stop" || last.finishReason === "end_turn";

    // ── AUTO-CONTINUE #1: output-limit truncation ─────────────────────
    // [AME C359] body extracted verbatim to ./output-limit-truncation.js
    const { planOutputLimitContinuation } = require("./output-limit-truncation");
    const _truncation = planOutputLimitContinuation({
      finishReason: last.finishReason,
      _autoContinueCount: _st._autoContinueCount,
      MAX_AUTO_CONTINUE,
    });
    if (_truncation) {
      _st._autoContinueCount = _truncation.count;
      console.warn(_truncation.log);
      return false;
    }

    // ── Clean-stop family (narration / dangling lead-in / completion gate)
    //    → _cleanStopDecision ──
    const _cs = _cleanStopDecision({
      steps,
      last,
      noTools,
      hasContent,
      cleanStop,
      _st,
      logger,
      allMessages,
      MAX_AUTO_CONTINUE,
    });
    if (_cs === "continue") return false;
    if (_cs === "stop") return true;

    return noTools && hasContent && cleanStop;
  };
}

module.exports = { makeStopWhen };
