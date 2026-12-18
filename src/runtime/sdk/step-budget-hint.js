/**
 * step-budget-hint.js — [w1130b] step-budget honest-stop suffix.
 *
 * WHY: when the per-turn step budget (step-budget.js, WorkBuddy learn-list #2)
 * stops the run, the user must never see a bare cut-off reply with zero
 * explanation — the same "silent stall" disease #960 F4 fixed for stuck-loop
 * stops (stuck-stop-hint.js). The hint names the budget, the consequence, and
 * the continuation path ("continue" resumes; AME missions auto-continue).
 *
 * PURE by construction (mirrors stuck-stop-hint.js): no logger, no mutation,
 * no I/O, no require. The caller owns the `fullText` assignment. Idempotent:
 * the repeat guard means a double application (retry re-entering delivery)
 * can never stack two suffixes.
 *
 * @param {{ fullText: string, _stoppedByStepBudget: boolean, _fullTextIsError: boolean }} p
 * @returns {string|null} hinted text, or null when no hint applies
 */
const STEP_BUDGET_HINT_SUFFIX =
  '\n\n⏱️ *(已達到呢個 turn 嘅步數上限 — 我停喺呢度避免喺循環入面燃燒 token。講聲「繼續」，我就會由目前進度接住做。 / Step budget for this turn is exhausted — I stopped here to avoid burning tokens in a loop. Say "continue" and I will resume from the current progress.)*';

function buildStepBudgetStopHint({ fullText, _stoppedByStepBudget, _fullTextIsError }) {
  if (!_stoppedByStepBudget || _fullTextIsError) return null;
  if (/步數上限|step budget.*exhaust/i.test(fullText || "")) return null; // idempotent
  if (fullText && fullText.trim()) return fullText + STEP_BUDGET_HINT_SUFFIX;
  return STEP_BUDGET_HINT_SUFFIX.trim(); // stopped before any text: the hint IS the reply
}

/** Host-thin entry: returns the hinted text or null. */
function appendStepBudgetHint({ fullText, _stoppedByStepBudget, _fullTextIsError }) {
  return buildStepBudgetStopHint({ fullText, _stoppedByStepBudget, _fullTextIsError });
}

module.exports = { buildStepBudgetStopHint, appendStepBudgetHint, STEP_BUDGET_HINT_SUFFIX };
