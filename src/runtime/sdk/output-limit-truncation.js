"use strict";

// [AME C359] AUTO-CONTINUE #1 -- output-limit truncation.
// Extracted verbatim from agent.js (zero behaviour change).
// The caller still owns the continuation budget variable, the assignment and
// the console.warn / return false sequence -- this module is a pure decision
// function over the last step's finishReason.
//
// Root cause of "agent stops mid-task, user has to type 'continue'":
//   finishReason="length"/"max_tokens" (output limit) -- the turn ended with no
//   continuation, so the user saw a cut-off answer. The partial assistant text
//   is already in message history, so the model simply continues where it
//   stopped. Capped (MAX_AUTO_CONTINUE) to prevent runaway loops.
//
// Returns { count, log } when the turn should be continued, otherwise null.
function planOutputLimitContinuation({ finishReason, _autoContinueCount, MAX_AUTO_CONTINUE }) {
  if (finishReason === "length" || finishReason === "max_tokens") {
    if (_autoContinueCount < MAX_AUTO_CONTINUE) {
      const count = _autoContinueCount + 1;
      const log = `[SDK:Agent] Output-limit truncation — auto-continuing (pass ${count}/${MAX_AUTO_CONTINUE})`;
      return { count, log };
    }
  }
  return null;
}

module.exports = { planOutputLimitContinuation };
