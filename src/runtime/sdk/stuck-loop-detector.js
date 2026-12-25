"use strict";
/**
 * stuck-loop-detector.js — STUCK-LOOP DETECTION (error-spiral fingerprint)
 *
 * Extracted verbatim from src/runtime/sdk/agent.js L1148-1169 (AME C332).
 * No behaviour change: same 3-step window, same fingerprint format, same
 * console.warn text, same stop semantics.
 *
 * WHY THIS EXISTS (original comments preserved inline below):
 * If the last 3 steps all called the same tool with identical args, the model
 * is stuck in an error spiral — stop immediately instead of burning tokens.
 *
 * FINGERPRINT NOTES (preserved verbatim):
 *  - Fingerprint covers ALL tool calls in a step, not just the first. Checking
 *    only toolCalls[0] fired falsely when multi-tool steps shared a first tool
 *    but differed in later calls.
 *  - SDK v6 carries tool args in tc.input (tc.args is the v5 API) — both read.
 *
 * CONTRACT: returns true to stop the turn. Falling through returns undefined
 * (falsy), which is exactly the pre-extraction fall-through behaviour.
 */

// [single-owner] One place that knows how a tool call's args are read
// (SDK v6: tc.input; v5: tc.args) and how a call becomes its fingerprint string.
function toolCallArgs(tc) {
  return tc.input ?? tc.args;
}
function toolCallFingerprint(tc) {
  return `${tc.toolName}::${JSON.stringify(toolCallArgs(tc))}`;
}

function detectStuckLoop({ steps, logger }) {
  // ── Stuck-loop detection ─────────────────────────────────────────────
  // If the last 3 steps all called the same tool with identical args,
  // the model is stuck in an error spiral. Stop immediately.
  if (steps.length >= 3) {
    // Fingerprint = ALL tool calls in the step (not just the first).
    // A real stuck loop is when every step makes exactly the same calls.
    // Checking only toolCalls[0] fired falsely when multi-tool steps had
    // the same first tool but different subsequent tools.
    const lastThree = steps.slice(-3).map((s) => {
      const calls = s.toolCalls || [];
      if (calls.length === 0) return null;
      // SDK v6: tool call args are in tc.input (not tc.args — that is v5 API)
      return calls.map(toolCallFingerprint).join("|");
    });
    logger.debug(
      `[SDK:Agent] 🔍 Stuck-loop check: [${lastThree.map((f) => (f ? f.slice(0, 80) : "null")).join(" | ")}]`,
    );
    if (lastThree.every((x) => x !== null && x === lastThree[0])) {
      console.warn("[SDK:Agent] ⚠️ Stuck loop detected — same tool+args 3× in a row. Stopping.");
      return true;
    }
  }
}

module.exports = { detectStuckLoop, toolCallArgs, toolCallFingerprint };
