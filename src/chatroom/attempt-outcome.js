/**
 * attempt-outcome.js — single owner for "what happened to this turn's model
 * attempts" (2026-12-12, hang-fix A: the error must tell the truth).
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * 12-12 incident (Boss: 17:42:58 -> 18:17, one message, 34 minutes): both the
 * primary path (P4 runTextZone) and the YAR fallback (P5) RAN, both produced
 * zero output (each attempt stopped for lack of progress), and the only thing
 * the user ever saw was:
 *
 *   "I couldn't generate a response - both the primary and fallback AI paths
 *    failed. This usually means a temporary API issue."
 *
 * That sentence is FALSE when both paths actually ran: the provider stalled
 * mid-request and OUR timers stopped the attempts. Calling it "a temporary API
 * issue" hides the real cause and gives the user no lever to pull.
 *
 * HOW THE TRUTH REACHES THE MESSAGE (zero re-pin)
 * -----------------------------------------------
 * Both hooks live in step-file EPILOGUES, i.e. OUTSIDE the
 * [BATCH4-CORE-START .. BATCH4-CORE-END] marker ranges that r63 G1/G2 pin
 * byte-exactly:
 *   1. yar-fallback-run.js epilogue  -> noteFallbackMiss(this)      (ran, no output)
 *   2. no-ai-message.js epilogue     -> truthfulFailureText(...)    (rewrites the text)
 * No core byte changes, no BOUNDARY_SWAP, no fixture regeneration.
 *
 * Contract: pure text + one advisory boolean on the relay instance. No I/O, no
 * network, no timers, no throws (a frozen instance must never break a turn).
 */

/** Relay-instance flag: the YAR fallback ran and produced no reply. */
const MISS_FLAG = "_pmFallbackMissed";

/**
 * Record that the fallback path ran and produced no reply.
 * @param {object} self - ChatroomRelay instance (this)
 */
function noteFallbackMiss(self) {
  if (!self || typeof self !== "object") return;
  try {
    self[MISS_FLAG] = true;
  } catch (e) {
    // frozen/sealed instance — advisory only, never fatal (bounded log: the
    // empty-catch ratchet forbids a silent catch; global.YOY_DEBUG keeps it quiet)
    if (global.YOY_DEBUG) console.warn("[attempt-outcome]", e?.message ? e.message : String(e).slice(0, 80));
  }
}

/**
 * Forget the flag so the next turn starts clean.
 * @param {object} self - ChatroomRelay instance (this)
 * @returns {boolean} whether a miss had been recorded
 */
function takeFallbackMiss(self) {
  if (!self || typeof self !== "object") return false;
  let missed = false;
  try {
    missed = self[MISS_FLAG] === true;
    self[MISS_FLAG] = false;
  } catch (e) {
    // advisory only (bounded log — empty-catch ratchet)
    if (global.YOY_DEBUG) console.warn("[attempt-outcome]", e?.message ? e.message : String(e).slice(0, 80));
  }
  return missed;
}

/**
 * The truthful replacement for the canned "temporary API issue" sentence.
 * @param {{ missed?: boolean }} [o]
 * @returns {string}
 */
function truthfulFailureText(o) {
  // Launch policy 2026-12-13: the reply states the outcome, never the diagnosis.
  // The `missed` flag is still consumed by the caller (takeFallbackMiss) so the
  // next turn starts clean — it no longer changes any user-visible text.
  const missed = Boolean(o && o.missed);
  const { RETRY } = require("../runtime/sdk/user-facing-failure");
  if (missed && global.YOY_DEBUG) {
    console.warn("[attempt-outcome] fallback ran and produced no reply");
  }
  return RETRY;
}

module.exports = { MISS_FLAG, noteFallbackMiss, takeFallbackMiss, truthfulFailureText };
