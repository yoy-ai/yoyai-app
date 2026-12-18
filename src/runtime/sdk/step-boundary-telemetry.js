/**
 * Step-boundary telemetry + truncation detection.
 * Extracted VERBATIM from agent.js onStepFinish (was L1192-1206, 15L) [AME C385]
 * — zero behaviour change.
 *
 * Contract preserved exactly:
 *  - touchProgress() still runs FIRST, still inside try/catch, so a throwing
 *    beacon (e.g. TDZ ReferenceError while the request is still being set up)
 *    is swallowed exactly as before. The caller passes a thunk precisely so
 *    this lookup stays inside the try.
 *  - logger.debug fires BEFORE the truncation warn — log ordering unchanged.
 *  - finishReason is reported unconditionally; the caller assigns it back.
 *  - Truncation is only ever reported as true (never reset), matching the
 *    "response was cut off" latch in the delivery path.
 *
 * Parameter names deliberately mirror the original locals so the body is
 * unmodified. agent.js owns the assignment; this module owns the decision.
 */
"use strict";

const logger = require("../logger");

/**
 * @param {object}   p
 * @param {object}   p.step          AI SDK step object (stepNumber/finishReason/usage/toolCalls)
 * @param {Function} p.touchProgress agent-owned progress beacon (thunk — resolved inside the try)
 * @returns {{stepTools: string[], tok: number, lastFinishReason: string, wasTruncated: boolean}}
 */
function handleStepBoundary({ step, touchProgress }) {
  try {
    touchProgress();
  } catch (_) {
    // expected, non-fatal: step boundary = task alive (watchdog reset) — a
    // throwing beacon (e.g. TDZ ReferenceError) must never break the boundary
    // best-effort watchdog beat — a throwing beacon (e.g. TDZ ReferenceError)
    // is expected here and must never fail the step boundary; swallowed by
    // contract (file header L6-10: "is swallowed exactly as before").
  }
  const stepTools = step.toolCalls?.map((tc) => tc.toolName) || [];
  const tok = step.usage?.totalTokens || 0;
  const lastFinishReason = step.finishReason; // AUTO-CONTINUE: track final step's reason
  logger.debug(
    `[SDK:Agent] Step ${step.stepNumber} — ${step.finishReason} | tools: [${stepTools.join(", ") || "none"}] | ${tok} tok`,
  );
  // DIAGNOSTIC: Truncation detection
  let wasTruncated = false;
  if (step.finishReason === "length" || step.finishReason === "max_tokens") {
    logger.warn(
      `[SDK:Agent] TRUNCATION DETECTED at step ${step.stepNumber} (finishReason: ${step.finishReason}). Usage: ${tok} tokens.`,
    );
    wasTruncated = true; // response was cut off — append continuation hint at delivery
  }
  return { stepTools, tok, lastFinishReason, wasTruncated };
}

module.exports = { handleStepBoundary };
