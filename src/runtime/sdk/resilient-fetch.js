const logger = require("../logger.js");
const _reqLifecycle = require("./provider-request-lifecycle");
/**
 * YOY SDK Runtime — Resilient AI fetch utilities
 * Extracted verbatim from providers.js (AME C454 knife 1, 2026-10-30).
 * Zero behavior change — see providers.js history for provenance.
 */

// ── Resilient AI fetch (2026-10-05) ──────────────────────────────────────────
// Tailscale MagicDNS intermittently fails name resolution (ENOTFOUND/EAI_AGAIN)
// which kills AI SDK calls as "Cannot connect to API" after exhausting SDK
// retries (all 4 land inside the same bad-DNS window). Short local retries
// with backoff ride out the window. Mirrors telegram.js _fetchRetry.
const _TRANSIENT_DNS = /ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|ECONNREFUSED|fetch failed|socket hang up|network/i;

// Hung-socket safety net for LLM fetch wrappers (PASS3-CLOSE-05, 2026-10-15).
// Wrappers below call raw fetch(); callers (AI SDK internals) usually pass no
// AbortSignal, so a dead socket could hang a call forever. 10 min cap is
// deliberately generous vs. long thinking-model streams; a caller-provided
// signal is always respected and never overridden.
const _LLM_FETCH_TIMEOUT_MS = 10 * 60 * 1000;
function _withTimeoutSignal(init) {
  if (init && init.signal) return init;
  return { ...(init || {}), signal: AbortSignal.timeout(_LLM_FETCH_TIMEOUT_MS) };
}
async function _resilientFetch(url, init = {}, attempts = 5) {
  init = _withTimeoutSignal(init); // one overall timeout budget across attempts
  let lastErr;
  for (let i = 1; i <= attempts; i++) {
    try {
      // [D 2026-12-12] Tell the run's stall timers that a provider request is open.
      // Bookkeeping only: the ticket never changes what fetch does or returns.
      const _ticket = _reqLifecycle.begin(url, init);
      let _res;
      try {
        _res = await fetch(url, init);
      } finally {
        _reqLifecycle.end(_ticket); // settled: headers arrived, or it threw
      }
      return _res;
    } catch (e) {
      lastErr = e;
      const code = (e && e.cause && e.cause.code) || e.code || e.message || String(e);
      if (i < attempts && _TRANSIENT_DNS.test(String(code))) {
        // [2026-11-21 fix] Connect-timeout storms on slow uplinks. Mini1 measured 0.5–9.1 s connect and 5–18 s
        // to first byte on a healthy provider, i.e. right at undici's 10 s connect ceiling: every other call died
        // as ETIMEDOUT, three short retries (400/800 ms) all landed in the same slow window, and the agent answered
        // NOTHING while its window stayed alive. Backoff now grows past the outage window (1.5 s → 3 s → 6 s → 12 s)
        // instead of hammering inside it.
        const backoff = Math.min(1500 * 2 ** (i - 1), 12000);
        logger.debug(
          "[providers] transient fetch error (" + code + ") — retry " + i + "/" + attempts + " in " + backoff + "ms",
        );
        await new Promise((r) => setTimeout(r, backoff));
        continue;
      }
      throw e;
    }
  }
  throw lastErr;
}

// Wrap any fetch (incl. existing thinking wrappers) with DNS-resilient retry.
function _resilient(fetchImpl) {
  if (!fetchImpl) return _resilientFetch;
  return async (url, init) => {
    try {
      // [D 2026-12-12] Tell the run's stall timers that a provider request is open.
      // Bookkeeping only: the ticket never changes what fetch does or returns.
      const _ticket = _reqLifecycle.begin(url, init);
      let _res;
      try {
        _res = await fetchImpl(url, init);
      } finally {
        _reqLifecycle.end(_ticket); // settled: headers arrived, or it threw
      }
      return _res;
    } catch (e) {
      const code = (e && e.cause && e.cause.code) || e.code || e.message || String(e);
      if (!_TRANSIENT_DNS.test(String(code))) throw e;
      logger.debug("[providers] wrapper fetch failed transiently (" + code + ") — delegating to resilient retry");
      return _resilientFetch(url, init);
    }
  };
}

// ONE request, no retry — for a caller that must spend a window exactly once.
// [D follow-up 2026-12-12] The background parked-key probe (parked-key-probe.js) sends one
// tiny request per parked key per window. maxRetries: 0 only stops the AI SDK's own retries;
// _resilient() adds up to 5 more below it. This wrapper keeps only the bookkeeping (the run's
// stall timers still hear the request open and settle). A caller's signal is respected, and
// the hung-socket timeout applies exactly as on every other route.
function _single(fetchImpl) {
  return async (url, init) => {
    const _ticket = _reqLifecycle.begin(url, init);
    try {
      return await (fetchImpl || fetch)(url, _withTimeoutSignal(init));
    } finally {
      _reqLifecycle.end(_ticket);
    }
  };
}

module.exports = {
  withTimeoutSignal: _withTimeoutSignal,
  resilientFetch: _resilientFetch,
  resilient: _resilient,
  single: _single,
};
