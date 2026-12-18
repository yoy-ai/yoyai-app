/**
 * Think budget helper — extracted from SDKAgent static (AME C250 knife-T).
 * Verbatim from agent.js thinkBudget L600-604; pure function, zero deps.
 * Anthropic budgetTokens: depth 0 = off, depth 1+ = MAXED (Boss directive).
 */
function thinkBudget(depth) {
  // Anthropic budgetTokens: depth 0 = off, depth 1+ = MAXED (Boss directive)
  // Deep/Ultra don't increase thinking budget — they add verification passes
  return depth > 0 ? 80000 : 0;
}

module.exports = { thinkBudget };
