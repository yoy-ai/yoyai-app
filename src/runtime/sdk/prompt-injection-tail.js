"use strict";
/**
 * [AME u264 seam-1] Prompt-tail injections — lifted BYTE-VERBATIM out of
 * agent-run-inner.js L308-L330 (zone sha1 7783653b55823d3a00b8445b6e88c2966d519957 after r182 debt-beat re-pin).
 *
 * Appends, in this order: advisory playbook hints (silent, never fatal),
 * confirmed user preferences, system health, re-entry brief. Called with
 * the agent as `this` so `this.getPlaybookHint` / `this.dataDir` keep their
 * original meaning — zero behaviour change.
 */
const { getUserPrefsInjection } = require("./user-prefs-injection");
const { getHealthInjection } = require("./health-injection");
const { getReentryInjectionBrief } = require("./reentry-injection");
const { getSituationInjection } = require("./situation-injection");
const { getPromptLawsInjection } = require("./prompt-laws-injection");
const logger = require("../logger");

function applyPromptInjections({ text, systemPrompt }) {
  // ── [Procedural Memory R&D 2026-09-16] Advisory playbook hints ────────
  // Appended AFTER buildSystemPrompt (same pattern as nerve/prefs) so the
  // 3-min prompt cache stays valid. Empty string = inject nothing (zero cost).
  try {
    const _pbHint = this.getPlaybookHint(text);
    if (_pbHint) systemPrompt += "\n\n" + _pbHint;
  } catch (e) {
    // IRON RULE: hints are silent - never fatal, the prompt still goes out.
    // WHY: silence must not erase the failure; one bounded trail line (r182
    // debt beat) shows the hint engine broke without breaking the run.
    logger.warn("[SDK:PromptTail] playbook hint failed: " + (e && e.message ? e.message : e));
  }

  // [NerveBus Phase 1] Inject system health into the LLM's awareness.
  // Appended AFTER buildSystemPrompt so the 3-min prompt cache stays valid —
  // health status changes per minute, prompt core does not.
  // [P2] Inject CONFIRMED user preferences (3+ observations) so the agent
  // actually obeys them. Read fresh each turn — user-preferences.json is tiny.
  // Appended AFTER buildSystemPrompt to keep the 3-min prompt cache valid.
  // [AME C285] Extracted verbatim to ./user-prefs-injection.js (zero behaviour change).
  const _prefsInject = getUserPrefsInjection(this);
  if (_prefsInject) systemPrompt += _prefsInject;

  // [AME C288] Extracted verbatim to ./health-injection.js (zero behaviour change).
  systemPrompt += getHealthInjection();

  // [AME C289] Extracted verbatim to ./reentry-injection.js (zero behaviour change).
  systemPrompt += getReentryInjectionBrief(this.dataDir);

  // [PC-AUTOMATION Wave1 P0-1] Situation Block — live automation ground truth
  // (browser tabs / known accounts / frontmost app), ≤60 tokens, zero LLM calls,
  // silent-off on any failure. Empty string when idle → zero prompt cost.
  systemPrompt += getSituationInjection();

  // [PC-AUTOMATION Wave1 P1-3] Automation Prompt Laws — three universal browser
  // discipline rules (tab reuse / identity before login actions / re-perceive
  // after popups). Static text, kill switch YOY_DISABLE_PROMPT_LAWS.
  systemPrompt += getPromptLawsInjection();
  return systemPrompt;
}

module.exports = { applyPromptInjections };
