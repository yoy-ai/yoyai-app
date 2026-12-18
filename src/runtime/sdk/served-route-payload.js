"use strict";
/**
 * served-route-payload.js — KEY-TRUTH payload for the outermost run result.
 *
 * [2026-11-08 KEY-TRUTH FIX] Extracted from agent-run-inner.js. The logic is
 * three lines of payload building, but inlining it pushed the run host past its
 * 724..800 line ratchet (guards r185 / r194 / r195 / r196 S8) — the ratchet
 * exists to force extraction, so extract rather than widen the pin.
 *
 * WHY THIS EXISTS: `_recordServedRoute()` in relay-slash-format-helpers.js
 * consumes `yarResult.keyFp`, but nothing ever PRODUCED it. So /status and
 * /model fell back to the SmartRouter's PRE-SORT prediction, which is chosen
 * before the turn and never updated after a cascade failover → Telegram kept
 * showing the wrong "current key" indefinitely.
 *
 * The two fields below make the served route truthful:
 *   servedKeyFp  — fingerprint (last 8 chars) of the key that really answered
 *   servedKeyIdx — exact index in config.apiKeys (disambiguates several keys of
 *                  the SAME provider+model; indexOf compares entry identity)
 * Cascade retries return their own payload, so the outermost result carries the
 * key that actually produced the answer.
 */

/**
 * @param {object|null} selected  SmartRouter selection ({selectedEntry})
 * @param {object|null} config    instance config ({apiKeys})
 * @returns {{servedKeyFp: string|null, servedKeyIdx: number|null}}
 */
function buildServedRoutePayload(selected, config) {
  const entry = selected && selected.selectedEntry ? selected.selectedEntry : null;
  const servedKeyFp = entry && entry.key ? "fp:" + String(entry.key).slice(-8) : null;
  let servedKeyIdx = null;
  try {
    const arr = (config && config.apiKeys) || [];
    const i = arr.indexOf(entry);
    servedKeyIdx = i >= 0 ? i : null;
  } catch {
    servedKeyIdx = null;
  }
  return { servedKeyFp, servedKeyIdx };
}

module.exports = { buildServedRoutePayload };
