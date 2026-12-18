/**
 * pre-llm-intel-injection.js — [AME u264 f0115 seam-3]
 *
 * Byte-verbatim lift of agent-run-inner.js L416–L464 (49 lines).
 * Zone sha1: a2ff8ce310022eadcecd12be716a3f046546bd9a
 *
 * Contract: caller MUST use .call(this, ctx) — the zone dereferences this._p2,
 * this.userDataPath and this.config (5 this-refs). Returns the 4 values the host
 * consumes downstream: plan / _dnaInjection / _isSimpleMsg / effectiveModel.
 */
"use strict";

async function runPreLlmIntelInjection(ctx) {
  const { text, thinkDepth, model, provider, modelName, logger } = ctx;

  const plan = { complexity: "complex" };
  logger.debug(`[SDK:Agent] 📋 Stage 1 → complex (always — model decides tools)`);

  // Phase 2 — record user message + detect milestones in the input (fire-and-forget)
  // [AME Cycle 304] Extracted verbatim to ./p2-record-user.js
  // (sessionCtx.addMessage("user") + preferenceConsolidator.observe(text);
  //  milestoneDetector block preserved DISABLED in module per fix/memory-bloat-root-cause).
  require("./p2-record-user").recordP2UserMessage({ p2: this._p2, text }); // seam (C304)

  // ── Emotional Engine + Relationship tick (fire-and-forget) ──
  // [AME Cycle 298] Extracted verbatim to ./emotional-tick.js
  // (4h+ session-start throttle + R11-F005 opt-out check + EmotionalEngine
  //  processMessage/detectEvents/detectEventsAI fire-and-forget cluster).
  const { runEmotionalTick } = require("./emotional-tick"); // seam (C298, after C297 inject arms)
  runEmotionalTick({ text, userDataPath: this.userDataPath });

  // ── YOY Intelligence Injection — unique enhancements per think depth ────
  // [AME Cycle 299] Extracted verbatim to ./dna-injection.js
  // (message complexity gate _isSimpleMsg + depth 0-3 DNA prompt assembly +
  //  buildVerificationPrompt arms; verbatim from agent.js L1150-1196 pre-extraction).
  const { buildDnaInjection } = require("./dna-injection"); // seam (C299, after C298 emotional-tick)
  const { dnaInjection: _baseDnaInjection, isSimpleMsg: _isSimpleMsg } = buildDnaInjection({
    text,
    thinkDepth,
  });
  // ── Research Mode directive (Boss directive Aug 2026) ──
  // [AME Cycle 300] Extracted to ./research-mode-directive.js + P0 REPAIR:
  // C299's `const` destructure made the old in-place `_dnaInjection +=` throw
  // `TypeError: Assignment to constant variable` on ANY researchy non-simple
  // message (sync, before the try block — turn died hard; no test covered the
  // path). The module now returns the suffix; the seam composes it — prompt
  // bytes identical to the pre-C299 append. Mode floor + researchy regex
  // preserved verbatim inside the module.
  const { buildResearchModeDirective } = require("./research-mode-directive"); // seam (C300, after C299 dna-injection)
  let _dnaInjection =
    _baseDnaInjection +
    buildResearchModeDirective({
      text,
      mode: this.config && this.config.research && this.config.research.mode,
      isSimpleMsg: _isSimpleMsg,
    });

  // ── 6. Wrap model for non-native reasoning providers (DeepSeek R1, QwQ) ──
  // [AME Cycle 301] Extracted to ./inline-think-wrap.js — provider predicate +
  // extractReasoningMiddleware wrap in factory form: ({model, provider,
  // modelName, thinkDepth, logger}) → wrapped|original model. Zero this-deps
  // (C237/C239 precedent); provider set + log line byte-identical.
  const { wrapInlineThinkModel } = require("./inline-think-wrap"); // seam (C301, after C300 research-mode-directive)
  const effectiveModel = wrapInlineThinkModel({ model, provider, modelName, thinkDepth, logger });

  return { plan, _dnaInjection, _isSimpleMsg, effectiveModel };
}

module.exports = { runPreLlmIntelInjection };
