// [AME C280] Extracted verbatim from agent.js _runInner phase-1 (zero behavior change).
// Caller passes its journal as tj; guard+queue verbatim (C277 pattern).
// ── Phase 5: Preplay — extract temporal statements from user message ──
// Always runs (no keyword gate), multilanguage safe via LLM.
// Best-effort — never blocks the main conversation flow.
function runPreplayTransition(tj, text, history) {
if (tj && text && text.length >= 60) {
  try {
    tj.queuePreplay(text, { turnNumber: (history || []).length }); // [FIX] turnCount was undeclared → ReferenceError swallowed by try/catch, preplay never ran
  } catch (_) {
    /* non-fatal */
  }
}
}

module.exports = { runPreplayTransition };
