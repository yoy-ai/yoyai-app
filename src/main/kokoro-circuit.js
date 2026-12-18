/**
 * Kokoro (local neural TTS) circuit breaker.
 *
 * Observed on a live Windows instance (QAFlash, 2026-11-20): the Kokoro model
 * files are absent, so every synthesis attempt logged
 *
 *   [Kokoro] ❌ Worker init failed: Kokoro models missing → downloading to ...\kokoro-model
 *   [TTS] TTS Kokoro chunk failed: ...
 *
 * every ~13 seconds for hours, spawn a fresh Python worker each time, and never
 * produced audio. A permanent install problem must fail ONCE with a clear
 * message instead of spawning a process per request.
 *
 * Design: permanent failures open a 15-minute window during which callers get
 * an immediate { blocked:true } answer (no spawn, no 30s timeout), and the error
 * is logged once per session instead of on every attempt.
 */
const OPEN_MS = 15 * 60 * 1000;

// Failures that will not fix themselves on the next request.
const PERMANENT =
  /(models?\s+missing|KOKORO_MODELS|no such file|modulenotfounderror|importerror|cannot find|not found)/i;

const state = { blockedUntil: 0, reason: "", failures: 0, loggedOnce: false };

function recordFailure(error, now = Date.now()) {
  state.failures++;
  state.reason = String(error == null ? "unknown" : error).slice(0, 200);
  if (PERMANENT.test(state.reason)) state.blockedUntil = now + OPEN_MS;
  return isBlocked(now);
}

function isBlocked(now = Date.now()) {
  return state.blockedUntil > now;
}

function blockedInfo(now = Date.now()) {
  if (!isBlocked(now)) return { blocked: false };
  return { blocked: true, reason: state.reason, retryAfterMs: state.blockedUntil - now };
}

// True exactly once per session (log dedupe for the error path).
function shouldLogOnce() {
  if (state.loggedOnce) return false;
  state.loggedOnce = true;
  return true;
}

function reset() {
  state.blockedUntil = 0;
  state.reason = "";
  state.failures = 0;
  state.loggedOnce = false;
}

module.exports = { recordFailure, isBlocked, blockedInfo, shouldLogOnce, reset, OPEN_MS, PERMANENT, _state: state };
