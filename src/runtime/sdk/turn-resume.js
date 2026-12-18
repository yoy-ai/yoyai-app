"use strict";
// [P3-84 2026-10-29] Turn-level auto-resume — "the turn must not die while the outage is transient".
// Boss directive (2026-10-29): agents must never stop mid-task. The cascade
// already walks keys WITHIN one attempt; this module covers the gap AFTER the
// whole cascade dies: bounded wait-and-retry rounds (45s/90s/180s ≈ 5¼ min of
// outage coverage), then — and only then — the honest error surfaces.
//
// Fleet evidence (David 2026-10-29): Tailscale-DNS stalls killed z.ai+Telegram
// +DeepSeek SIMULTANEOUSLY for 1–3 min windows; every key failed, the cascade
// exhausted, and the turn died instantly with "I had trouble processing that".
// The outage was always shorter than the turn was worth.
//
// FATAL errors never resume (auth 401/403, invalid key, moderation, context
// overflow, or a 400 that is OUR OWN bad request — e.g. the P3-76 luna case):
// retrying those is waste and hides bugs. AbortError never resumes.

const MAX_TURN_RESUME_ROUNDS = 3;
const RESUME_DELAYS_MS = [45_000, 90_000, 180_000];

const TRANSIENT_RE =
  /empty_completion|cannot connect|fetch failed|etimedout|econnreset|econnrefused|enotfound|eai_again|socket hang up|rate.?limit|too many requests|429|\b50[023]\b|overloaded|service unavailable|network error|connection (reset|closed|interrupted|error)/i;
const FATAL_RE =
  /\b40[13]\b|invalid[ _]api[ _]?key|incorrect api key|unauthorized|forbidden|moderation|context.*(exceed|too large|overflow)|maximum context|prompt is too long/i;

/** True when a whole-cascade death looks like a transient outage worth waiting out. */
function isTurnResumeEligible(err) {
  if (!err) return false;
  if (err.name === "AbortError" || err.name === "AI_AbortError") return false;
  const msg = String(err.message || err.statusText || err);
  if (!msg) return false;
  if (FATAL_RE.test(msg)) return false;
  return TRANSIENT_RE.test(msg);
}

/** Backoff for a 1-based resume round (45s / 90s / 180s). */
function resumeDelayMs(round) {
  const i = Math.min(Math.max(round, 1), RESUME_DELAYS_MS.length) - 1;
  return RESUME_DELAYS_MS[i];
}

/**
 * Sleep in slices so a user abort (checked via shouldAbort) can cut the wait
 * short. Returns false when aborted, true when the full delay elapsed.
 */
async function waitResumeDelay(ms, { sliceMs = 15_000, shouldAbort = null } = {}) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (shouldAbort && shouldAbort()) return false;
    const slice = Math.min(sliceMs, deadline - Date.now());
    await new Promise((r) => setTimeout(r, slice));
  }
  return !(shouldAbort && shouldAbort());
}

module.exports = { MAX_TURN_RESUME_ROUNDS, RESUME_DELAYS_MS, isTurnResumeEligible, resumeDelayMs, waitResumeDelay };
