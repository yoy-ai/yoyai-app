/**
 * status-vocabulary.js — the ONE place an AME unit status is defined.
 *
 * WHY (row OPS/status-vocabulary-split-terminal-set): the vocabulary was split four ways.
 *   • mission-store.js         owned UNIT_STATUS
 *   • working-set-compiler.js  carried a byte-identical literal COPY — the classic drift vector
 *   • unit-executor.js         invented a 7th value "failed" that UNIT_STATUS never had
 *   • mission-scheduler.js     held a private TERMINAL_BLOCK set
 * Nothing linked any of that to the sanctioned coverage-ledger writer (~/YOY/ops/ledger-append.sh), whose
 * accepted tokens are exactly DONE|FAIL|ENV|BLOCKED. Consequence a user feels: a unit that ended "parked" —
 * the most common AME terminal outcome, 12 parked units across 5 missions at the 2026-11-22 review — had no
 * honest token. The only way to record it was to lie about it (call it DONE or BLOCKED).
 *
 * The ledger fix is NOT to invent tokens in the writer (that is Boss-side ops tooling and other agents call
 * it). The fix is to make the absence of a token an EXPLICIT, TESTED DECISION instead of silence. Every
 * terminal status must appear in LEDGER_TOKEN_BY_STATUS; a `null` token means "the ledger genuinely cannot
 * express this outcome — never encode it as DONE".
 *
 * Pinned by src/tests/unit/status-vocabulary-terminal-set.test.js, which source-extracts both this block and
 * the writer's case pattern, so editing either side alone fails there.
 */

/** Unit lifecycle states. Terminal = the unit will not run again on its own. */
const UNIT_STATUS = Object.freeze({
  PENDING: "pending",          // not started
  RUNNING: "running",          // in progress (this session)
  DONE: "done",                // verified complete
  BLOCKED: "blocked",          // hit a wall, needs input/decision
  PARKED: "parked",            // set aside to continue other work (revisit later)
  REVIEW: "review",            // result ready, awaiting human review
});

/** The terminal subset — exactly the states a unit cannot leave without a human or a re-plan. */
const TERMINAL_UNIT_STATUS = Object.freeze({
  DONE: "done",
  BLOCKED: "blocked",
  PARKED: "parked",
  REVIEW: "review",
});

const TERMINAL_SET = new Set(Object.values(TERMINAL_UNIT_STATUS));

/**
 * Outcome → coverage-ledger token. `null` is a deliberate decision, not a gap: the writer has no token that
 * tells the truth about that outcome, so it must never be silently coerced into DONE/BLOCKED.
 */
const LEDGER_TOKEN_BY_STATUS = Object.freeze({
  done: { token: "DONE", note: "verified complete — evidence required by the writer" },
  blocked: { token: "BLOCKED", note: "wall hit, needs a human decision" },
  parked: { token: "FAIL", note: "did not complete; parked for retry — FAIL, never DONE" },
  review: { token: null, note: "result awaiting human review — the ledger has no REVIEW token; do not write as DONE" },
});

/** True only for the shipped terminal statuses. Unknown input is false, never truthy-by-accident. */
function isTerminalUnitStatus(status) {
  return TERMINAL_SET.has(status);
}

/**
 * Map a unit status to a ledger token.
 * @returns {string|null} token for a terminal status (null = not representable), null for non-terminal/unknown
 */
function toLedgerToken(status) {
  if (!isTerminalUnitStatus(status)) return null;
  const decision = LEDGER_TOKEN_BY_STATUS[status];
  return decision ? decision.token : null;
}

module.exports = {
  UNIT_STATUS,
  TERMINAL_UNIT_STATUS,
  LEDGER_TOKEN_BY_STATUS,
  isTerminalUnitStatus,
  toLedgerToken,
};
