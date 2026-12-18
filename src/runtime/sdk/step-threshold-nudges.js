"use strict";

// [AME C363] Extracted VERBATIM from agent.js prepareStep Layers 1 / 2 / 3 / 3b
// (was L1187-1231, 2,696B / 45L). Pure threshold arithmetic over
// { maxSteps, stepNumber, steps } -- no `this`, no closure state, no side effects
// beyond the descriptor returned. Source order L1 -> L2 -> L3 -> 3b is preserved
// exactly, and every hit still means "return now" in the caller.
//
// Return shapes:
//   { log, nudge }       -> caller does console.warn(log); return _tailNudge(nudge)
//   { log, strip: true } -> caller does console.warn(log); return { system: finalSystemPrompt, tools: {} }
//   null                 -> nothing fired; fall through to Layer 5 (silent marathon)

function planStepThresholdNudge({ maxSteps, stepNumber, steps }) {
  // Layer 1: Progress check at step 20
  if (stepNumber === 20) {
    const toolCount = steps.filter((s) => s.toolCalls?.length).length;
    const textSteps = steps.filter((s) => (s.text?.trim().length || 0) > 20).length;
    if (toolCount > 16 && textSteps < 2) {
      return {
        log: `[SDK:Agent] 🛑 Step 20 — ${toolCount} tools, ${textSteps} text. Progress check.`,
        nudge:
          `\n\n[🛑 STEP 20 CHECK: ${toolCount} tool calls, ${textSteps} text responses.\n` +
          `If you're making progress, continue. If stuck → reassess your approach.\n` +
          `Remember the user's ORIGINAL request.]`,
      };
    }
  }

  // Layer 2: Wrap-up signal (~70% of max)
  const _wrapStep = Math.floor(maxSteps * 0.7);
  if (maxSteps !== Infinity && stepNumber === _wrapStep) {
    const remaining = maxSteps - _wrapStep;
    return {
      log: `[SDK:Agent] ⚠️ Step ${_wrapStep} — wrap-up signal (${remaining} steps remaining).`,
      nudge:
        `\n\n[⚠️ STEP ${_wrapStep} — ${remaining} steps remaining. Start wrapping up.\n` +
        `Focus on delivering results. No new subtasks.]`,
    };
  }

  // Layer 3: Final delivery signal (~88% of max)
  const _finalStep = Math.floor(maxSteps * 0.88);
  if (maxSteps !== Infinity && stepNumber === _finalStep) {
    const remaining = maxSteps - _finalStep;
    return {
      log: `[SDK:Agent] 🔴 Step ${_finalStep} — final delivery (${remaining} steps left).`,
      nudge:
        `\n\n[🔴 STEP ${_finalStep} — DELIVER NOW. ${remaining} steps left.\n` +
        `DO NOT start new actions or subtasks — partial results are an acceptable deliverable; report what you have NOW.\n` +
        `Summarize what you accomplished and explicitly name what is not yet finished.]`,
    };
  }

  // Layer 3b: Hard enforcement (~95% of max) — strip all tools
  // Some models (GLM-5.1) ignore soft system prompt signals.
  // Remove all tools so the model can ONLY produce text.
  // Unlimited tier: no cap, no strip (user chose truly unlimited).
  const _stripStep = Math.floor(maxSteps * 0.95);
  if (maxSteps !== Infinity && stepNumber >= _stripStep) {
    return {
      log: `[SDK:Agent] 🛑 Step ${stepNumber} — tools stripped. Text-only delivery.`,
      strip: true,
    };
  }

  return null;
}

module.exports = { planStepThresholdNudge };
