/**
 * [AME Cycle 322] Phase 4c Section Enricher — extracted VERBATIM from
 * agent.js L2233-2266 (setImmediate body of the Phase 4c block).
 * Factory form: ({ scm, fullText, text }) => void — zero this-deps
 * (C306/C307 precedent: phase2-triggers / scm-post-response).
 * Caller keeps the fullText.trim() gate; this module owns the async
 * fire-and-forget enrichSections call (ONE controlled LLM call per 4h
 * session, self-throttled inside enrichSections). Best-effort: the
 * enricher must never break chat.
 *
 * [W1110-A131 observability] "never break chat" must NOT mean "never leave a
 * trace". Both failure modes used to vanish into a bare empty catch, so
 * relationship/emotional enrichment could be permanently dead (module rename,
 * corrupt enricher state, LLM wiring change) and the only symptom was slightly
 * blander replies — indistinguishable from "enricher ran, found nothing".
 * Now: one warn per site per process (log stays clean) + monotonic counters
 * exposed for probes. Behaviour is unchanged — still non-fatal, still zero
 * throws, still no await (fire-and-forget contract preserved).
 */
"use strict";

// Real counters (not a renamed object) so an audit/probe can read them.
let emoMemFailures = 0;
let enrichFailures = 0;
let _emoMemWarned = false;
let _enrichWarned = false;

function _briefErr(e) {
  try {
    if (e && typeof e.message === "string") return e.message;
    if (e && typeof e.code === "string") return e.code;
    return String(e);
  } catch (_err) {
    // hostile getter on the error object — diagnostics must never throw here
    return "unstringifiable error";
  }
}

function getSectionEnricherStats() {
  return { emoMemFailures, enrichFailures };
}

function fireSectionEnricher(ctx) {
  const { scm, fullText, text } = ctx;
  setImmediate(async () => {
    try {
      const _relE = require("./memory/relationship-engine");
      const _gsE = scm?.generativeService || null;
      let _emoMem = [];
      // [2026-10-14 review] _sessionCount was an undeclared bare identifier here
      // (sloppy-mode silent undefined → `|| 0` masked it). Emotional enrichment
      // always saw sessionCount=0. Load it the same way as the E2 path above.
      const _sessionCount = _relE.load?.()?.sessionCount || 0;
      try {
        const _es = require("./memory/emotional-engine").load?.();
        _emoMem = Array.isArray(_es?.memory)
          ? _es.memory.slice(-5).map((x) => `[${x.type || "?"}] ${x.emotion || ""}`)
          : [];
      } catch (_e) {
        // Degraded, not fatal: this pass continues with no emotional context.
        emoMemFailures += 1;
        if (!_emoMemWarned) {
          _emoMemWarned = true;
          console.warn(
            "[SECTION-ENRICHER] emotional memory unavailable — enrichment continues without emotional context (non-fatal):",
            _briefErr(_e),
          );
        }
      }
      _relE.enrichSections(
        {
          userText: text,
          aiText: fullText.slice(0, 800),
          sessionCount: _sessionCount || 0,
          emotionalMemory: _emoMem,
        },
        _gsE,
      );
    } catch (_e) {
      /* enricher must never break chat */
      enrichFailures += 1;
      if (!_enrichWarned) {
        _enrichWarned = true;
        console.warn(
          "[SECTION-ENRICHER] section enrichment failed — relationship/emotional sections will not update this pass (chat unaffected):",
          _briefErr(_e),
        );
      }
    }
  });
}

module.exports = { fireSectionEnricher, getSectionEnricherStats };
