"use strict";
/**
 * sleep.js — SINGLE OWNER for the promise-based millisecond wait.
 *
 * search-quality.js:138, runtime/lifecycle/index.js:460 and
 * runtime/browser-controller.js:313 held byte-identical `_sleep` copies
 * (debt-scan dup_name family, 2026-11-20 13:49 beat). Three free-to-drift
 * copies of a wait primitive is the copy-paste-drift class the dup signal
 * exists for. Callers keep their `_sleep` name via alias so call sites are
 * untouched; behavioural wait POLICY (Brave throttle gap, lifecycle
 * kill-wait, browser settle) stays at its own single owner in each caller.
 */
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

module.exports = { sleep };
