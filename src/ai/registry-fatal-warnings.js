"use strict";
/**
 * registry-fatal-warnings.js — ONE place that decides which registry warnings
 * are FATAL (must never be published or propagated).
 *
 * `validateRegistry()` (src/ai/registry-schema.js) reports an undeclared
 * `uiPlacement` key as a WARNING, never an error. That single class is promoted
 * to fatal here, so every gate that can ship or propagate the registry agrees on
 * what "not publishable" means:
 *
 *   scripts/validate-registry.js  — the publish gate (npm run registry:validate)
 *   scripts/sync-registry.js      — propagates the truth file to every runtime copy
 *
 * WHY this class is fatal (measured 2026-12-13 on c47a505c7): the retired pair
 * { "capabilities": true, "chat": false } shipped on 15 models, was read by NO
 * runtime, and left `mainApiSelectable` UNSPECIFIED — which api-keys-models.js
 * reads as *allowed* (`uiPlacement?.mainApiSelectable !== false`). An inert
 * intent therefore silently widened the model picker.
 *
 * Every OTHER warning class (derived emoji, unverified pricing, unknown
 * capability key) stays advisory. This is not fail-on-any-warning.
 */

const UNKNOWN_UI_PLACEMENT_MSG = "unknown uiPlacement key";

/** Is this single warning report entry fatal? */
function isFatalWarning(w) {
  return !!w && w.msg === UNKNOWN_UI_PLACEMENT_MSG && String(w.path || "").includes(".uiPlacement.");
}

/** All fatal entries in a warnings array (never null/undefined). */
function fatalPlacementWarnings(warnings) {
  return (Array.isArray(warnings) ? warnings : []).filter(isFatalWarning);
}

/** Split a warnings array into { fatal, advisory } in one pass. */
function partitionWarnings(warnings) {
  const all = Array.isArray(warnings) ? warnings : [];
  const fatal = all.filter(isFatalWarning);
  const advisory = all.filter((w) => !isFatalWarning(w));
  return { fatal, advisory };
}

module.exports = {
  UNKNOWN_UI_PLACEMENT_MSG,
  isFatalWarning,
  fatalPlacementWarnings,
  partitionWarnings,
};
