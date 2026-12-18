/**
 * cdp-domain-guard.js — [BU-gap U8] G10 CDP-level domain guard.
 *
 * BU mirror: browser-use arms Fetch.enable request interception on the main
 * frame and sweeps per-cell tabs against a domain allow/block policy. YOY's
 * CDP lane has NO request-level gate (Fetch.enable: 0 hits repo-wide) — the
 * domain policy only lives at the tab-governor level. When a task is pinned
 * to a single site, a main-frame request gate stops in-page redirects and
 * window.open escapes from silently dragging automation onto other origins.
 *
 * Contract (safety-first, mirroring house discipline):
 *   - DEFAULT OFF: armed ONLY when YOY_CDP_DOMAIN_GUARD is set
 *     ("block:evil1.com,evil2.com" or "allow:only-this.com").
 *   - Never throws; arm failure -> {ok:false,reason} + one bounded warn.
 *   - Non-gating: if Fetch.enable or requestPaused handling fails, the page
 *     keeps loading UNGUARDED (fail-open) — automation must never freeze.
 *   - Observation-first for blocked requests: we abort the request and log;
 *     we never synthesize responses.
 *   - session-scoped: disarm() clears patterns + handler; disconnect() path
 *     calls disarm via cdp-session teardown wiring.
 *
 * Constant provenance: REQUEST_STAGE "Request" (pre-response abort is the
 * cheapest enforcement point); patterns matched host-suffix, case-insensitive.
 */

const logger = require("../runtime/logger.js");

let _armed = false;
let _mode = null; // "block" | "allow"
let _patterns = [];
let _disarmFn = null;
// [BU-gap U8 ratchet] bounded swallow stats — every catch has a statement
// (w1116 discipline) and the counts are visible via state().
const _swallowStats = { requestFallback: 0, fetchDisable: 0, disarmFn: 0 };

function _parseSpec(spec) {
  if (!spec || typeof spec !== "string") return { mode: null, patterns: [] };
  const [rawMode, rawList] = spec.split(":", 2);
  const mode = String(rawMode || "")
    .trim()
    .toLowerCase();
  if (mode !== "block" && mode !== "allow") return { mode: null, patterns: [] };
  const patterns = String(rawList || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (!patterns.length) return { mode: null, patterns: [] };
  return { mode, patterns };
}

function _hostMatches(host, pattern) {
  if (!host || !pattern) return false;
  const h = String(host).toLowerCase();
  return h === pattern || h.endsWith("." + pattern);
}

/**
 * Decide what to do with a request URL under the current policy.
 * Pure — exposed for unit tests.
 */
function decideRequest(url, mode = _mode, patterns = _patterns) {
  if (mode !== "block" && mode !== "allow") return { action: "pass", reason: "guard not configured" };
  let host = "";
  try {
    host = new URL(String(url)).hostname;
  } catch (_) {
    return { action: "pass", reason: "unparseable url — fail-open" };
  }
  const matched = patterns.some((p) => _hostMatches(host, p));
  if (mode === "block") {
    return matched
      ? { action: "abort", reason: `host ${host} matches block pattern` }
      : { action: "pass", reason: "no block match" };
  }
  // allow mode: matched hosts pass, everything else aborts
  return matched
    ? { action: "pass", reason: "allow-listed" }
    : { action: "abort", reason: `host ${host} not in allow list` };
}

/**
 * Arm the guard on a connected CDP client. NO-OP (armed=false) unless the
 * env spec parses. Never throws.
 */
async function armIfEnabled(client) {
  if (_armed) return { ok: true, alreadyArmed: true };
  const { mode, patterns } = _parseSpec(process.env.YOY_CDP_DOMAIN_GUARD);
  if (!mode) return { ok: true, armed: false, reason: "YOY_CDP_DOMAIN_GUARD unset or invalid — guard stays OFF" };
  if (!client || !client.Fetch || typeof client.Fetch.enable !== "function") {
    return { ok: false, reason: "client.Fetch unavailable" };
  }
  try {
    _mode = mode;
    _patterns = patterns;
    await client.Fetch.enable({ requestStage: "Request" });
    client.Fetch.requestPaused(async ({ requestId, request } = {}) => {
      try {
        const decision = decideRequest(request && request.url);
        if (decision.action === "abort") {
          await client.Fetch.failRequest({ requestId, errorReason: "BlockedByClient" });
          logger?.warn?.(`[cdp-domain-guard] aborted ${request && request.url} — ${decision.reason}`);
        } else {
          await client.Fetch.continueRequest({ requestId });
        }
      } catch (e) {
        // fail-open per request: a handler error must never wedge the page
        try {
          await client.Fetch.continueRequest({ requestId });
        } catch (_) {
          _swallowStats.requestFallback += 1;
          // [W50 ratchet round 2] cold path (failRequest AND continueRequest both
          // failed) — logged so the swallow is visible, counted so it is bounded.
          logger?.warn?.(
            `[cdp-domain-guard] continueRequest fallback failed (request settled elsewhere, count ${_swallowStats.requestFallback})`,
          );
        }
        logger?.warn?.(`[cdp-domain-guard] handler error (request passed unguarded): ${e && e.message}`);
      }
    });
    _armed = true;
    _disarmFn = () => {
      try {
        client.Fetch.disable().catch(() => {
          _swallowStats.fetchDisable += 1;
          logger?.warn?.(`[cdp-domain-guard] Fetch.disable continuation failed (count ${_swallowStats.fetchDisable})`);
        });
      } catch (e) {
        _swallowStats.fetchDisable += 1;
        logger?.warn?.(
          `[cdp-domain-guard] Fetch.disable threw synchronously (count ${_swallowStats.fetchDisable}): ${e && e.message}`,
        );
      }
    };
    logger?.info?.(
      `[cdp-domain-guard] armed mode=${mode} patterns=[${patterns.join(",")}] (main-frame Request stage, fail-open)`,
    );
    return { ok: true, armed: true, mode, patterns };
  } catch (e) {
    _mode = null;
    _patterns = [];
    return { ok: false, reason: `Fetch.enable failed: ${e && e.message}` };
  }
}

function disarm() {
  if (_disarmFn) {
    try {
      _disarmFn();
    } catch (e) {
      _swallowStats.disarmFn += 1;
      logger?.warn?.(`[cdp-domain-guard] disarm wrapper failed (never blocks teardown): ${e && e.message}`);
    }
  }
  _armed = false;
  _mode = null;
  _patterns = [];
  _disarmFn = null;
  return { ok: true, disarmed: true };
}

function state() {
  return { armed: _armed, mode: _mode, patterns: [..._patterns], swallowStats: { ..._swallowStats } };
}

module.exports = {
  armIfEnabled,
  disarm,
  decideRequest,
  state,
  _parseSpec,
  _hostMatches,
};
