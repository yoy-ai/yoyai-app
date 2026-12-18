"use strict";
/**
 * silent-marathon-checkpoint.js — LAYER 5 SILENT-MARATHON CHECKPOINT (unlimited tier)
 *
 * Extracted verbatim from src/runtime/sdk/agent.js L1241-1265 (AME C361).
 * No behaviour change: same outer guard (maxSteps === Infinity && stepNumber > 20 &&
 * stepNumber % 40 === 0), same 12-step tool-only window, same per-step predicate
 * (>0 toolCalls AND <20 trimmed text chars), same console.warn text, same nudge
 * text, same ordering obligation (caller must still run this BEFORE Layer 4).
 *
 * WHY THIS EXISTS (original agent.js comments preserved verbatim):
 * Regression: with maxSteps=Infinity a task can tool-loop for 45+ min with ZERO
 * text to the user (typing indicator forever = perceived dead agent). New user
 * messages then queue behind the marathon ("even more stuck"). Every 40 tool-only
 * steps in unlimited mode: strip tools for ONE step → the model must write the
 * user a visible progress report; the turn ends and continues on "continue"
 * (established graceful-exit UX). MUST run BEFORE Layer 4 (both fire on %10/%40).
 *
 * CONTRACT: ({ maxSteps, stepNumber, steps }) -> { log, nudge } | null.
 * PURE: zero `this`, zero await, no closure mutation, does not log, does not call
 * _tailNudge. The CALLER owns console.warn + _tailNudge + the early return, so the
 * enclosing prepareStep early-return semantics are untouched (C359/C360 pattern).
 */

function planSilentMarathonCheckpoint({ maxSteps, stepNumber, steps }) {
  // ── Layer 5: SILENT-MARATHON CHECKPOINT (unlimited tier) — 2026-09-16 Charles ──
  if (maxSteps === Infinity && stepNumber > 20 && stepNumber % 40 === 0) {
    const _ckptRecent = steps.slice(-12);
    const _ckptToolOnly = _ckptRecent.every((s) => (s.toolCalls?.length || 0) > 0 && (s.text?.trim().length || 0) < 20);
    if (_ckptToolOnly) {
      return {
        log: `[SDK:Agent] 🏁 Step ${stepNumber} — silent-marathon checkpoint: tools off for this step, forcing visible progress report`,
        nudge:
          `\n\n[🏁 CHECKPOINT — step ${stepNumber}, tools are disabled for this one step.\n` +
          `Write the user a SHORT progress update now: (1) what you have completed so far, (2) what is next,\n` +
          `(3) end with one line: "Reply 'continue' and I'll keep going."\n` +
          `Do not apologize. Be concrete and brief. Tools return automatically next turn.]`,
      };
    }
  }
  return null;
}

module.exports = { planSilentMarathonCheckpoint };
