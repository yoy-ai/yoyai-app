"use strict";
/**
 * record-served-route-safe.js — [KEY-TRUTH 2026-11-08]
 *
 * WHY: `/status` and `/model` must report the key that ACTUALLY served the turn.
 * Only `relay-pm-run.js` (main chat path) ever called `_recordServedRoute()`.
 * The attachment path, the fallback path and the autoloop/mission path never
 * did — so any turn that took one of those routes left `routing.lastServed`
 * unset. `_resolveCurrentKey()` then fell back to `priorityList[0]`, which is
 * the user's STATIC #1 preference, not the served key. Result (Boss-reported):
 * "Telegram always displays an incorrect current key".
 *
 * This helper centralises the recording so every turn path reports the truth
 * with one line, and it can never break a turn (telemetry must not throw).
 *
 * @param {object} relay     the chatroom relay instance (owns _recordServedRoute)
 * @param {object} result    the yar.run() result ({provider, model, servedKeyIdx, servedKeyFp})
 * @param {object|null} fallbackRouteKey  pre-turn selection ({index|idx, keyFp})
 * @returns {{idx:number|null, keyFp:string|null}|null}
 */
function recordServedRouteSafe(relay, result, fallbackRouteKey) {
  try {
    if (!relay || typeof relay._recordServedRoute !== "function") return null;
    if (!result || !result.provider) return null;

    const rk = fallbackRouteKey || {};
    const rkIdx = Number.isInteger(rk.index) ? rk.index : Number.isInteger(rk.idx) ? rk.idx : null;

    // Prefer what the SDK agent ACTUALLY served over the pre-turn prediction.
    const idx = Number.isInteger(result.servedKeyIdx) ? result.servedKeyIdx : rkIdx;
    const keyFp = result.servedKeyFp || result.keyFp || rk.keyFp || null;

    relay._recordServedRoute({
      provider: result.provider,
      model: result.model || null,
      idx,
      keyFp,
    });
    return { idx, keyFp };
  } catch (_e) {
    // Telemetry only — never break a turn.
    return null;
  }
}

module.exports = { recordServedRouteSafe };
