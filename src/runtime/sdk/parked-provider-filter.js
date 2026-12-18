/**
 * [C421] Parked-provider filter — extracted from providers.js selectModel().
 *
 * P2-13 parks a provider whose plan is exhausted (markProviderTerminal) and
 * agent.js drops its maxRetries to 0. That was not enough: selection still
 * walked the chain in priority order, so the parked provider was re-picked every
 * turn and each turn re-burned the SDK's 4 retries (~20 s) before cascading.
 * Measured on David 2026-10-28 (z.ai 7-day cap, parked the whole time):
 *   10:47 57 s | 10:53 36.5 s | 10:57 36.8 s | 11:00 38.4 s
 * against 3.5-7.1 s of real model latency.
 *
 * Runs AFTER sticky promotion on purpose: cache affinity must never resurrect a
 * plan the circuit breaker has already declared dead.
 *
 * FAIL-OPEN: when every entry belongs to a parked provider we return the input
 * unchanged. A fully parked chain means the TTL logic is wrong, not that the user
 * has no keys — losing one wasted retry beats "No AI provider configured".
 */
// Rate limit for the "skipping parked key(s)" line. Measured 2026-11-18: 1887 occurrences in 12h on one worker,
// 2075 on another, all identical. One line per 30 minutes is enough to prove the breaker is engaged; a CHANGE in the
// parked set is still logged immediately because that is new information.
const LOG_EVERY_MS = 30 * 60 * 1000;
let _lastLogAt = 0;
let _lastSignature = "";

function _shouldLog(signature) {
  const now = Date.now();
  if (signature !== _lastSignature) {
    _lastSignature = signature;
    _lastLogAt = now;
    return true;
  }
  if (now - _lastLogAt >= LOG_EVERY_MS) {
    _lastLogAt = now;
    return true;
  }
  return false;
}

function filterParkedProviders(apiKeys) {
  try {
    if (!Array.isArray(apiKeys) || apiKeys.length < 2) return apiKeys;
    const { isProviderTerminalDead, isEntryTerminalDead } = require("./agent-helpers");
    const _deadProvider = typeof isProviderTerminalDead === "function" ? isProviderTerminalDead : () => false;
    const _deadEntry = typeof isEntryTerminalDead === "function" ? isEntryTerminalDead : () => false;
    // [2026-12-09 Boss directive] A parked key is NOT handed to the user's turn —
    // not even once per window. The probe used to happen here: once every
    // PROBE_EVERY_MS selection let exactly ONE attempt through, and that attempt
    // was the user's real message with the full context. A still-dead key then
    // cost the user a failed cascade slot. The one test attempt is now made by
    // the BACKGROUND probe (parked-key-probe.js) with a 1-token request; a key
    // whose quota came back is cleared there and reappears here on the normal
    // path. Park TTL and probe cadence are unchanged (agent-helpers-provider-state.js).
    const alive = apiKeys.filter((e) => {
      if (!e?.provider) return true;
      if (_deadProvider(e.provider)) return false;
      return !_deadEntry(e); // parked → skipped, no exceptions
    });
    if (alive.length === 0 || alive.length === apiKeys.length) return apiKeys;
    const _parkedSig = apiKeys
      .filter((e) => alive.indexOf(e) === -1)
      .map((e) => `${e && e.provider}:${e && e.key ? String(e.key).slice(-6) : "?"}`)
      .sort()
      .join(",");
    if (_shouldLog(_parkedSig)) {
      console.warn(
        `[SDK:Providers] ⏸ Skipping ${apiKeys.length - alive.length} parked key(s) — plan exhausted, circuit breaker open`,
      );
    }
    return alive;
  } catch (err) {
    // Park filter is best-effort — never block selection. Report once so a
    // broken require can't silently disable the breaker again (that failure mode
    // is exactly what this module exists to prevent).
    if (!filterParkedProviders._warned) {
      filterParkedProviders._warned = true;
      console.warn(`[SDK:Providers] ⚠️ Park filter disabled: ${err && err.message}`);
    }
    return apiKeys;
  }
}

module.exports = { filterParkedProviders };
