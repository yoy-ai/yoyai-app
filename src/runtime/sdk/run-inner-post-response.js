// [AME u264 f0209 seam-7] Extracted VERBATIM from agent-run-inner.js runInner L1044-L1113 (70L).
// Zone: post-response side-effect island â€” the five fire-and-forget consumers that
//       must see the final assistant text:
//         1. post-task memory write (complexity gate lives inside that module)
//         2. Phase 2 triggers (>=100 chars + 60s rate-limiter gates stay in the zone)
//         3. SCM post-response (Quality Guardian + mission tracker)
//         4. freshness stale-answer QGate
//         5. section enricher (self-throttled to one LLM call / 4h)
// Contract: `fire(ctx)` â€” a PLAIN, non-awaited call. The zone body holds no top-level
// await, so scheduling order is byte-identical to the in-host version.
// `this` (._p2 / ._p2LastRun / ._scm / .dataDir) preserved via .call(this); every
// dependency is required INLINE inside the zone, so the module needs no seam imports
// beyond `logger` (same dir => same relative specifier as the host module scope).
// zone-sha1 5475736e0ef85a79c085746c7d759f041aae2462
"use strict";

const logger = require("../logger"); // identical specifier + dir as host module scope

function fire(ctx) {
  const { text, toolsUsed, plan, _toolResultDigest, effectiveSystemPrompt, _actionLedger } = ctx;
  let fullText = ctx.fullText; // `let`: zone reassigns it inside the setImmediate (pre-existing dead-binding semantics preserved)
  // >>> ZONE BEGIN (u264 seam-7) â€” byte-verbatim host L1044-L1113
    // [AME C323] Extracted verbatim to ./post-task-memory-write.js (zero
    // behaviour change): complexity gate + fire-and-forget setImmediate body.
    // Seam passes the 4 locals the block reads.
    require("./post-task-memory-write").firePostTaskMemoryWrite({ text, fullText, toolsUsed, plan });

    // ── Phase 2 — post-response triggers (RE-ENABLED v2 — rate-limited) ──
    // Tracks AI reply, detects failures, extracts lessons.
    // [v2 Fix] Rate-limited: max 1 write per 60s per detector.
    // MilestoneDetector remains disabled (was the primary spam source).
    // Outputs go to /lessons/ and /failures/ dirs — NOT bulk-loaded into prompt.
    // Instead, MISSION.md (P1) picks up the latest entries for context injection.
    // [Optimization] Skip Phase 2 quality gate + memory for simple responses (<100 chars)
    // Saves 2-3 API calls per trivial interaction. Simple Q&A doesn't need quality analysis.
    if (this._p2 && fullText.trim() && fullText.length >= 100) {
      this._p2.sessionCtx.addMessage("assistant", fullText);
      // Rate limiter: only run Phase 2 detection every 60 seconds
      if (!this._p2LastRun || Date.now() - this._p2LastRun > 60000) {
        this._p2LastRun = Date.now();
        // [AME Cycle 306] setImmediate body extracted VERBATIM to ./phase2-triggers
        // Gate (>=100 chars) + 60s rate limiter stay here; async chain in module.
        const { firePhase2Triggers } = require("./phase2-triggers"); // seam (C306)
        firePhase2Triggers({
          p2: this._p2,
          dataDir: this.dataDir,
          scm: this._scm,
          fullText,
          text,
          plan,
          toolsUsed,
          toolResultDigest: _toolResultDigest,
          logger,
        });
      }
    }

    // ── Phase 4b: SCM post-response (fire-and-forget) ──────────────────
    // Quality Guardian check + mission tracker update with AI response.
    // [AME Cycle 307] setImmediate body extracted VERBATIM to ./scm-post-response
    // Gate stays here; format-note append kept caller-side (fullText ownership).
    if (this._scm && fullText.trim()) {
      setImmediate(async () => {
        try {
          const { fireScmPostResponse } = require("./scm-post-response"); // seam (C307)
          const { formatNote } = await fireScmPostResponse({
            scm: this._scm,
            ledger: _actionLedger,
            effectiveSystemPrompt,
            fullText,
            logger,
          });
          if (formatNote) fullText += formatNote;
        } catch (_) {
          /* non-fatal — SCM must never block the response */
        }
      });
    }

    // [AME C372] Freshness QGate extracted VERBATIM to ./freshness-stale-disclaimer.js
    require("./freshness-stale-disclaimer").flagStaleAnswer({ text, toolsUsed, logger });

    // ── Phase 4c: [Wave 3 / A2] Section Enricher (fire-and-forget) ─────
    // ONE controlled LLM call per 4h session (self-throttled inside
    // enrichSections). Updates relationship.md learning sections; essence
    // is injected into the NEXT turn's prompt by context.js buildEssence().
    // [AME Cycle 322] setImmediate body extracted VERBATIM to ./section-enricher
    // Gate (fullText.trim()) stays here; this._scm passed via ctx (zero this-deps).
    if (fullText.trim()) {
      const { fireSectionEnricher } = require("./section-enricher"); // seam (C322)
      fireSectionEnricher({ scm: this._scm, fullText, text });
    }
  // <<< ZONE END
}

module.exports = { fire };
