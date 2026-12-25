/**
 * Emotional Engine + Relationship tick — fire-and-forget cluster.
 *
 * [AME Cycle 298] Extracted VERBATIM from agent.js (§4 SPECIALIST ORCHESTRA
 * tail zone, L1145-1208 pre-extraction). Behaviour preserved byte-for-byte:
 *   - 4h+ throttled session-start tick (Wave 1 / E2 ordering fix)
 *   - R11-F005 relationship-framing opt-out intent check
 *   - EmotionalEngine.processMessage + recordMilestonesFromEvents bridge (Wave 1 / A1)
 *   - P1 AI fallback detectEventsAI with Wave 2.1 mergeOnly semantics
 *
 * Zero `this` dependencies — plain params only (C237/C239 factory precedent):
 *   runEmotionalTick({ text, userDataPath })
 *
 * All requires resolve to the same singletons agent.js used (require cache):
 *   ./memory/emotional-engine, ./generative-service, ./memory/relationship-engine,
 *   ../../memory/identity-core.js — paths unchanged, module lives in same dir.
 *
 * [W1109] Silent-catch sweep: the eight bare `catch (_) {}` sites below used to
 * make emotional/relationship persistence fail with ZERO trace — the user sees
 * "YOY forgot our last conversation" while the log says nothing at all. Each
 * site now reports ONE bounded, identity-only line (see EMOTION_TRAIL_CAP).
 * Control flow is unchanged: every site is still fire-and-forget, the outer
 * wrapper still never throws into agent.run(), and no return value changes.
 */
"use strict";

const EmotionalEngine = require("./memory/emotional-engine");
const generativeService = require("./generative-service");

// ═══════════════════════════════════════════════════════════════════════════
// [W1109] Degraded trail — bounded, identity-only, and it can never throw
// back into the tick it is observing.
//
// Codes (stable, greppable — one line per code per process):
//   identity_owner_name   identity-core load failed -> owner falls back to "Boss"
//   rel_session_tick      4h session-start tick failed -> sessionCount frozen
//   rel_optout_intent     opt-out intent check failed -> framing unchanged
//   emotional_process     processMessage threw -> this message updates no state
//   milestones_primary    milestone bridge (heuristic pass) failed
//   detect_events_guard   heuristic detector threw -> AI fallback skipped
//   detect_events_ai      detectEventsAI promise rejected -> AI events dropped
//   milestones_ai_merge   milestone bridge (AI mergeOnly pass) failed
//   tick_outer            relationship-engine require/load failed -> whole tick off
//
// Contract: ONE line per code per process, hard cap 9 codes, identity only
// (err.code || err.name — never err.message, which can carry user text such as
// the very message being analysed), and the trail itself can never throw.
// ═══════════════════════════════════════════════════════════════════════════
const EMOTION_TRAIL_CAP = 9;

// [launch-2 2026-12-20] One tick per turn. The prompt-phase prime (emotional-prime.js,
// called from agent-run-inner BEFORE buildSystemPrompt) and the intel-phase call carry
// the SAME text milliseconds apart — the second is a no-op. A real next user turn is
// always >2s later (model round-trip), so this window can never swallow a real message.
let _lastTickText = null;
let _lastTickAt = 0;
const _TICK_DEDUPE_MS = 2000;
const _emotionTrailSeen = new Set();
let _emotionTrailFailures = 0; // trail/logger failures — counter capture, never rethrow

function _emotionTrailCode(err) {
  try {
    return (err && (err.code || err.name)) || "unknown";
  } catch (_) {
    return "unknown";
  }
}

function logError(site, err) {
  try {
    if (_emotionTrailSeen.has(site) || _emotionTrailSeen.size >= EMOTION_TRAIL_CAP) return;
    _emotionTrailSeen.add(site);
    console.warn(`[emotional-tick] degraded: ${site} (${_emotionTrailCode(err)})`);
  } catch (_trailErr) {
    _emotionTrailFailures += 1; // a failing sink must never break the tick
  }
}

// Single owner for the milestone bridge (was: byte-identical try/catch hand-written at both call sites).
function _recordMilestones(site, _rel, text, events, sessionCount, rhythm) {
  try {
    _rel.recordMilestonesFromEvents(text, events, sessionCount, rhythm);
  } catch (e) {
    logError(site, e);
  }
}

function runEmotionalTick({ text, userDataPath } = {}) {
  try {
    const _rel = require("./memory/relationship-engine");

    // [launch-2 2026-12-20] same-turn re-entry dedupe (see _TICK_DEDUPE_MS).
    const _tickNow = Date.now();
    if (_lastTickText === text && _tickNow - _lastTickAt < _TICK_DEDUPE_MS) return;
    _lastTickText = text;
    _lastTickAt = _tickNow;

    // [Wave 1 / E2 Fix] The session tick now runs BEFORE the session count is
    // read. Previously the tick ran after, so the emotional engine received the
    // pre-increment count and emotional-state.md lagged relationship.md by one
    // session (live evidence: 53 vs 54). It self-corrected on the next message,
    // but the FIRST message of every session always processed stale state.
    // [P0 Fix 2026-08-23] onSessionStart() had ZERO callers, so sessionCount
    // stayed frozen at its QA-injected value (1, a TestUser run on 2026-07-21)
    // and the stage hint was stuck at "Day 1 — First Meeting" forever. Now:
    // tick once per agent run() entry, throttled to one real session gap (4h+).
    try {
      const _data0 = _rel.load();
      const _last = _data0?.lastSeen ? new Date(_data0.lastSeen).getTime() : 0;
      const _gapMs = Date.now() - _last;
      if (!_data0 || _gapMs > 4 * 60 * 60 * 1000) {
        let _ownerName = "Boss";
        try {
          const { IdentityCore } = require("../../memory/identity-core.js");
          _ownerName = new IdentityCore(userDataPath).load().getOwnerName() || "Boss";
        } catch (e) {
          logError("identity_owner_name", e);
        }
        _rel.onSessionStart(_ownerName);
      }
    } catch (e) {
      logError("rel_session_tick", e);
    }

    const _sessionCount = _rel.load()?.sessionCount || 0; // post-tick (E2)
    // [R11-F005] relationship-framing opt-out intent, mirroring the emotional
    // engine's _EMOTION_OFF_RE check inside processMessage(). I/O-guarded.
    try {
      _rel.checkOptOutIntent(text);
    } catch (e) {
      logError("rel_optout_intent", e);
    }
    // [launch-2 2026-12-20] The primary pass is now SYNCHRONOUS: buildHint() reads
    // emotional-state.md when the system prompt is built, which happens BEFORE this
    // intel phase runs — so the EMOTIONAL STATE section always lagged the user by
    // one message ("我好唔開心" → the prompt still said calm).
    try {
      const _emo = EmotionalEngine.processMessage(text, _sessionCount);
      // [Wave 1 / A1] Bridge the detectors that just fired onto milestone
      // templates — zero LLM cost, idempotent, I/O-guarded. See
      // relationship-engine.recordMilestonesFromEvents().
      _recordMilestones("milestones_primary", _rel, text, _emo?.events, _sessionCount, _emo?.rhythm);
    } catch (e) {
      logError("emotional_process", e);
    }
    setImmediate(() => {
      // [P1] AI fallback — only when heuristics found nothing and message is substantive.
      // detectEventsAI itself gates on length ≥ 60 chars, so short replies stay zero-cost.
      try {
        if (EmotionalEngine.detectEvents(text).length === 0) {
          EmotionalEngine.detectEventsAI(text, generativeService)
            .then((aiEvents) => {
              if (aiEvents.length > 0) {
                // [Wave 2.1 / P0-2] mergeOnly: apply the late AI events WITHOUT
                // re-running session-start/decay logic (the first pass did all
                // of that seconds ago).
                const _emo2 = EmotionalEngine.processMessage(text, _sessionCount, aiEvents, { mergeOnly: true });
                _recordMilestones("milestones_ai_merge", _rel, text, _emo2?.events, _sessionCount, _emo2?.rhythm);
              }
            })
            .catch((e) => logError("detect_events_ai", e));
        }
      } catch (e) {
        logError("detect_events_guard", e);
      }
    });
  } catch (e) {
    logError("tick_outer", e);
  }
}

module.exports = { runEmotionalTick, logError };
