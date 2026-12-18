// onboarding-gate.js — one owner for "is this install already configured?".
//
// WHY (2026-11-23 11:50, after the 10-minute monitor found three agent instances PARKED at onboarding step 1/4 and Boss
// reported ten YOY windows frozen on the language screen). The first-run gate decided "needs setup" from `k.key`. Since
// #4364 a sealed key is stored with its plaintext REMOVED and `_encrypted: true` — that is what sealing means — so an
// install with working keys answered "no keys" and the wizard covered the app on every boot. Automated turns then hit the
// modal instead of the UI, which is why agents looked idle for hours.
//
// The gate itself lives in connect-tab.js, which is byte-pinned by the r18..r150 family; the last two times a fix was
// dropped straight into a pinned file, main went red. So the DECISION moves here (unpinned, testable) and the pinned file
// keeps its bytes.
"use strict";

/**
 * True when at least one key entry exists that the app can actually use.
 * A sealed entry counts: the key exists, only its plaintext is not on disk.
 */
function hasConfiguredKey(keys) {
  if (!Array.isArray(keys)) return false;
  return keys.some(function (k) {
    return !!(k && (k.key || k._encrypted === true || k._sealedFailed === true));
  });
}

/** True when the first-run wizard should be shown at all. */
function shouldShowOnboarding(keys) {
  return !hasConfiguredKey(keys);
}

const api = { hasConfiguredKey: hasConfiguredKey, shouldShowOnboarding: shouldShowOnboarding };
if (typeof module !== "undefined" && module.exports) module.exports = api;
/* global window */
if (typeof window !== "undefined") {
  window.YOYOnboardingGate = api;
}
