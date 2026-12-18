/**
 * parked-key-probe.js — background revival probe for parked keys.
 *
 * Boss directive 2026-12-09: "如果要 check 嘅時候… 我哋係真係要 check到… 係有 quota，唔係就咁睇下"
 *
 * WHY THIS EXISTS
 * A key parked by markEntryTerminal (plan cap / insufficient balance) used to be
 * revived by SELECTION: once every PROBE_EVERY_MS, filterParkedProviders handed
 * the parked key exactly one attempt — and that attempt was the user's real turn
 * with the full conversation context. If the quota was still gone, the user paid
 * a failed cascade slot to learn what a 1-token request could have told us.
 *
 * This module moves the probe off the user's turn entirely:
 *   - a background timer scans the parked set on a short cadence
 *   - a parked key whose probe window is open gets ONE tiny real request
 *     (maxOutputTokens: 1, prompt "ping") through the SAME provider factory the
 *     real turn uses, so the answer is about the real key, real model, real quota
 *   - success → clearEntryTerminal: the key is back on the normal path at its own
 *     priority position, normally within one scan interval of the quota returning
 *   - failure → nothing changes: the key stays parked for its full TTL and the
 *     failed window is consumed, so it is not re-probed every scan
 *
 * WHAT IT DOES NOT DO
 *   - it never touches the park TTL (isEntryTerminalDead / markEntryTerminal own it)
 *   - it never selects, reorders or promotes a key — selection is unchanged
 *   - it never probes a key that is not parked
 *   - it skips local providers (lmstudio / jan / llamacpp / ollama): no key, no quota
 *
 * COST BOUND
 * At most one 1-token request per parked key per PROBE_EVERY_MS (15 min). With N
 * parked keys that is ≤ N × 96 requests a day, each a few tokens.
 *
 * FAILURE SAFETY
 * Every probe is wrapped: a throw, a timeout or a provider factory error is a
 * failed probe (key stays parked) and never reaches the caller. The timer is
 * unref'd so it can never keep the process alive, and stop() clears it.
 */
"use strict";

const SCAN_EVERY_MS = 60 * 1000;
const PROBE_TIMEOUT_MS = 20 * 1000;
const PROBE_PROMPT = "ping";

let _timer = null;
let _scanning = false;
let _stopRequested = false;

/**
 * One tiny real request against one parked entry.
 * Resolves true when the provider accepted it (the key has quota), false otherwise.
 * Never rejects.
 */
async function probeParkedEntry(entry) {
  if (!entry || !entry.provider || !entry.key) return false;
  const provider = String(entry.provider);
  // Local providers have no key and no plan cap — a park there is not a quota park.
  const { COMPAT_PROVIDERS } = require("./providers-data");
  if (COMPAT_PROVIDERS[provider] && COMPAT_PROVIDERS[provider].local) return false;

  let timeoutHandle = null;
  try {
    const { generateText } = require("ai");
    const { createProviderInstance } = require("./providers");
    // [D follow-up 2026-12-12] singleShot: exactly one request per window on EVERY provider.
    // The fetch layer below the SDK retries transient errors up to 5 times (_resilient), so
    // maxRetries: 0 alone did not hold this contract once the compat route joined the other
    // routes on resilient-fetch.
    const model = createProviderInstance(provider, entry.key, { baseURL: entry.baseURL, singleShot: true })(
      entry.model || undefined,
    );
    const timeout = new Promise((_resolve, reject) => {
      timeoutHandle = setTimeout(() => reject(new Error("park probe timeout")), PROBE_TIMEOUT_MS);
      if (timeoutHandle.unref) timeoutHandle.unref();
    });
    await Promise.race([
      generateText({
        model,
        prompt: PROBE_PROMPT,
        maxOutputTokens: 1,
        maxRetries: 0,
      }),
      timeout,
    ]);
    return true;
  } catch (_err) {
    // A failed probe is the expected outcome for a genuinely dead key — not an error.
    return false;
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
  }
}

/**
 * Scan the parked set once and probe every entry whose window is open.
 * Returns { scanned, probed, revived } for logging and tests.
 */
async function scanOnce(now = Date.now()) {
  const state = require("./agent-helpers-provider-state");
  const parked = typeof state.getParkedProbeTargets === "function" ? state.getParkedProbeTargets(now) : [];
  const out = { scanned: parked.length, probed: 0, revived: 0 };
  for (const { entry } of parked) {
    try {
      out.probed += 1;
      const alive = await probeParkedEntry(entry);
      if (alive) {
        state.clearEntryTerminal(entry);
        out.revived += 1;
        console.warn(
          `[SDK:ParkProbe] ✅ Key ${entry.provider}/${String(entry.key).slice(-6)} has quota again — revived to normal selection`,
        );
      }
    } catch (e) {
      // A single bad entry must not stop the rest of the scan — but it is recorded,
      // never swallowed: a scan-step that throws is a bug worth seeing.
      console.warn(
        `[SDK:ParkProbe] scan step failed for ${entry.provider}/${String(entry.key).slice(-6)}: ${(e && e.message) || e}`,
      );
    }
  }
  if (out.probed > 0 && out.revived === 0) {
    console.warn(`[SDK:ParkProbe] probed ${out.probed} parked key(s) — still no quota, staying parked`);
  }
  return out;
}

/** Start the background probe (idempotent). */
function startParkedKeyProbe(opts = {}) {
  if (_timer) return _timer;
  _stopRequested = false;
  const scanEveryMs = opts.scanEveryMs || SCAN_EVERY_MS;
  const tick = async () => {
    if (_scanning || _stopRequested) return;
    _scanning = true;
    try {
      await scanOnce();
    } catch (e) {
      console.warn(`[SDK:ParkProbe] scan failed: ${(e && e.message) || e}`);
    } finally {
      _scanning = false;
    }
  };
  const first = setTimeout(tick, opts.startDelayMs || scanEveryMs);
  if (first.unref) first.unref();
  _timer = setInterval(tick, scanEveryMs);
  if (_timer.unref) _timer.unref();
  return _timer;
}

/** Stop the background probe and wait for an in-flight scan to finish. */
async function stopParkedKeyProbe() {
  _stopRequested = true;
  if (_timer) {
    clearInterval(_timer);
    _timer = null;
  }
  while (_scanning) await new Promise((r) => setTimeout(r, 25));
}

module.exports = {
  probeParkedEntry,
  scanOnce,
  startParkedKeyProbe,
  stopParkedKeyProbe,
  SCAN_EVERY_MS,
  PROBE_TIMEOUT_MS,
  __parkProbeState: () => ({ running: _timer !== null, scanning: _scanning }),
};
