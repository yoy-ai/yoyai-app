"use strict";
/**
 * quality-gate-prompt — [AME Cycle 342] verbatim extraction from agent.js L1987-2013.
 *
 * Builds the Quality Gate review prompt string (VERIFICATION / ADVERSARIAL pass).
 * Pure: no I/O, no logging, no timers, no side effects. Returns a string.
 *
 * Identifiers are preserved verbatim from the source zone — nothing renamed.
 * The caller keeps the pass loop, the debug log, the stall/ceiling timers and
 * the message assembly exactly as before (log sequence unchanged).
 */
function buildVerifyPrompt({
  _passLabel,
  _pass,
  _QUALITY_GATE_PASSES,
  _hasToolCalls,
  _actionLedgerCheck,
  _isFinalPass,
}) {
  let _verifyPrompt = "\n\n[QUALITY GATE — " + _passLabel + " PASS " + _pass + "/" + _QUALITY_GATE_PASSES + "\n";
  _verifyPrompt += "Review your response above against the original request.\n";

  if (_hasToolCalls && _actionLedgerCheck) {
    _verifyPrompt += "\nTOOL RESULTS TO VERIFY:\n" + _actionLedgerCheck.items.join("\n") + "\n";
    _verifyPrompt += _actionLedgerCheck.summary + "\n";
  }

  _verifyPrompt += "\nCHECK THESE SYSTEMATICALLY:\n";
  _verifyPrompt += "1. COMPLETENESS: Did you address every part of the user's request?\n";
  _verifyPrompt +=
    "2. ACCURACY: Are all claims, code, and findings verified? If code was written — was syntax checked?\n";
  _verifyPrompt += "3. EDGE CASES: What failure scenarios did you miss?\n";
  _verifyPrompt += "4. CLAIMS VS EVIDENCE: Does every claim have tool evidence backing it? Any claim without proof?\n";

  if (_isFinalPass) {
    _verifyPrompt += "\nADVERSARIAL CHALLENGE: You are a ruthless reviewer. Find the WEAKEST point in your response. ";
    _verifyPrompt += "If you find any issue — fix it now. Use tools to verify (check_syntax, run_tests, web_search).\n";
  } else {
    _verifyPrompt += "\nIf issues found → fix them and return the improved version.\n";
    _verifyPrompt += "If already correct → confirm briefly and return as-is.\n";
  }
  _verifyPrompt += "]\n";
  return _verifyPrompt;
}

module.exports = { buildVerifyPrompt };
