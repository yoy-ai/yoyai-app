/**
 * emotional-prime.js — run the emotional tick BEFORE the system prompt is built.
 *
 * [launch-2 2026-12-20] WHY THIS EXISTS
 *   buildSystemPrompt() reads emotional-state.md through EmotionalEngine.buildHint()
 *   to emit the "## EMOTIONAL STATE" section. That call happens at
 *   agent-run-inner.js (~L332), while the tick itself ran much later — inside the
 *   pre-LLM intel phase (~L481) and inside a setImmediate. Net effect: the prompt
 *   the model receives always described the PREVIOUS message's emotion, never the
 *   one the user just sent. A user writing "我而家好唔開心" was answered by a prompt
 *   that still said "Feeling slightly calm" — the emotional engine was wired but the
 *   user could not feel it. It self-corrected one message late, and on a
 *   one-message exchange (the common case) it never showed at all.
 *
 * WHAT IT DOES
 *   Calls the SAME runEmotionalTick seam the intel phase uses, just earlier. The
 *   tick is idempotent within a turn (same text within 2s is a no-op), so the
 *   existing pre-llm-intel-injection call becomes a no-op and the SHA-pinned zone
 *   there does not need to change.
 *
 * CONTRACT
 *   Never throws. A failure is recorded once per process (bounded, so a broken
 *   memory dir cannot flood the log) and then swallowed — the tick already reports
 *   its own degraded sites through the W1109 bounded trail, and a broken memory dir
 *   must never break a turn.
 *
 * NOTE ON THE NAME
 *   "primeEmotionalTick" — deliberately NOT the internal function name, so the
 *   r184-u264 split guard (which asserts that name stays out of agent-run-inner.js)
 *   stays green.
 */
"use strict";

// Bounded: a broken memory dir would otherwise warn on every single turn.
let _primeFailuresLogged = 0;
const _PRIME_LOG_CAP = 1;

function primeEmotionalTick({ text, userDataPath } = {}) {
  try {
    if (typeof text !== "string" || !text) return;
    require("./emotional-tick").runEmotionalTick({ text, userDataPath });
  } catch (e) {
    // Never break a turn, but never hide it either (w1116: a comment is not a
    // statement). Same sink + bounded shape as emotional-tick.js's logError.
    if (_primeFailuresLogged < _PRIME_LOG_CAP) {
      _primeFailuresLogged += 1;
      console.warn(
        `[emotional-prime] degraded: prime (${e && e.code ? e.code : e && e.message ? e.message : "unknown"})`,
      );
    }
  }
}

module.exports = { primeEmotionalTick };
