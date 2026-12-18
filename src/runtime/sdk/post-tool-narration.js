"use strict";

/**
 * Post-tool narration detection — [AME C357] extracted VERBATIM from
 * src/runtime/sdk/agent.js L1127-1145 (zero behaviour change).
 *
 * Pure predicate: zero `this`, zero await, zero closure mutation.
 * The guard condition (noTools && hasContent && cleanStop &&
 * steps.length >= 2) STAYS in agent.js — only the decision body moved.
 *
 * @param {Object} p
 * @param {Array}  p.steps  full streamed step list (AI SDK v6)
 * @param {Object} p.last   last step
 * @returns {boolean} true when this looks like post-tool narration
 */
function detectPostToolNarration({ steps, last }) {
  const prev = steps[steps.length - 2];
  const prevHadTools = prev?.toolCalls?.length > 0;
  const textLen = last.text?.trim().length || 0;
  // Heuristic: if previous step ran tools AND this text is under 600 chars,
  // it's narration. Real final answers after tool work are typically much longer.
  if (prevHadTools && textLen < 600) {
    console.warn(
      `[SDK:Agent] Post-tool narration detected (${textLen} chars after tool step). Continuing for full response.`,
    );
    return true;
  }
  return false;
}

module.exports = { detectPostToolNarration };
