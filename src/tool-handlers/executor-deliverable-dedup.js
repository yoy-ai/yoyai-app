/**
 * executor-deliverable-dedup.js — deliverable dedup gate family
 * [AME C748, 2026-11-07] extracted from tool-executor.js dispatcher arms.
 *
 * History: create_document ran blind until the 2026-11-05 report storm
 * (24 duplicate Tokyo reports across overlapping sessions) forced the
 * G2 deliverable dedup pre-flight into the dispatcher; u1-gate-coverage
 * found create_pdf was the one remaining unguarded family (2026-11-06).
 * The inline gate bodies pushed both arms past the r126 switch seal
 * (≤6 logic lines), so the shared pre-flight + post-record logic moved
 * here byte-parity; the arms keep a thin call + the manifest pointer
 * comment (g2-gate-coverage pins the wiring).
 *
 * Contract (unchanged):
 *   · dedup:false opts out entirely (programmatic callers / AutoLoop)
 *   · manifest failures NEVER block creation (lazy require, try/catch)
 *   · reuse returns success:true + deduped:true + reused:true
 *   · record only lands for real successes that were not dedup hits
 */

/**
 * Pre-flight: returns the reuse-result object when a duplicate deliverable
 * already exists, or null when creation should proceed. Never throws.
 */
function deliverableDedupCheck(args) {
  if (args?.dedup !== false) {
    try {
      const { check: _dedupCheck } = require("../runtime/deliverable-manifest.js");
      // [2026-11-11 A3] force: the reuse message always told callers "retry
      // with force: true" but neither the gate nor this handler accepted it, so
      // a legitimate new document on a shared topic had no escape hatch at all.
      const gate = _dedupCheck({ title: args?.title, force: args?.force === true });
      if (gate.action === "reuse") {
        return {
          success: true,
          deduped: true,
          reused: true,
          path: gate.existingPath,
          dedupScore: gate.score,
          message: `📄 ${gate.message}`,
          attachments: [],
        };
      }
    } catch (_) {
      /* non-fatal: dedup pre-flight is best-effort — manifest failures must never block creation */
      /* intentional non-fatal: dedup must never block creation — skip gate on manifest failure */
    }
  }
  return null;
}

/**
 * Post-success record: lands a manifest entry for real (non-deduped)
 * successes that produced a path. Never throws.
 */
function deliverableDedupRecord(source, args, result) {
  if (result?.success && !result.deduped && result.path) {
    try {
      const { record: _dedupRecord } = require("../runtime/deliverable-manifest.js");
      _dedupRecord({
        title: args?.title || require("path").basename(String(result.path)),
        filePath: result.path,
        source,
      });
    } catch (_) {
      /* best-effort */
    }
  }
}

module.exports = { deliverableDedupCheck, deliverableDedupRecord };
