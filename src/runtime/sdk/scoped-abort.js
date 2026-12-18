// ── Scoped abort (P5 SCOPED-ABORT, 2026-10-17) ──────────────────────────────
// [AME Cycle 388] body extracted from SDKAgent#abort(); the stub in agent.js
// delegates with `this` as agent. This module owns the read / abort / delete /
// clear paths of the per-topic AbortController map, so that map's lifecycle
// lives in exactly one place instead of being scattered across run() and abort().
//
// [AME Cycle 390] REGISTER path joined the module too — agent.js#run() now calls
// registerTopicAbort() instead of touching the map inline. The map's whole
// lifecycle (register / abort / delete / clear) is owned here, nowhere else.
//
// Contract preserved verbatim: scoped form returns killed(bool), global form
// returns true/false, and tracking failures never escape as exceptions.
"use strict";

const { makeWarnOnce, emsg } = require("../../tools/warn-once-owner");
const _abortWarn = makeWarnOnce("sdk:scoped-abort");

// [2026-11-22 Charles, row 80] Abort-trace emitter. Lives OUTSIDE registerTopicAbort
// so the "no console.* in the tracking catch" guard keeps its meaning; its own
// failure path routes into the bounded once-log owner instead of swallowing.
function _traceAbortRegister(_k, meta, controller) {
  try {
    console.warn(
      "[abort-trace] register topic=" +
        _k +
        " source=" +
        ((meta && meta.source) || "interactive") +
        " ctrl=" +
        (controller && controller.__traceId ? controller.__traceId : "n/a"),
    );
  } catch (e) {
    _abortWarn("trace", "abort-trace emit failed: " + emsg(e));
  }
}

// [2026-11-22 Charles, row 80] Preempt-side abort-trace emitter (extracted for the
// same reason as _traceAbortRegister: no empty catch, one bounded owner).
function _traceAbortPreempt(topicId, controller) {
  try {
    console.warn(
      "[abort-trace] preempt topic=" +
        topicId +
        " ctrl=" +
        (controller && controller.__traceId ? controller.__traceId : "n/a"),
    );
  } catch (e) {
    _abortWarn("trace-preempt", "abort-trace preempt emit failed: " + emsg(e));
  }
}

// [AME C390] P5 SCOPED-ABORT registration — map controller → topicId so relay can
// abort ONE topic's in-flight run (smart-merge) without killing parallel topics.
// Verbatim semantics from agent.js#run(): lazy Map creation, `"_global"` fallback
// key for topic-less runs, and tracking must NEVER break the run (swallow throws).
function registerTopicAbort(agent, topicId, controller, meta) {
  try {
    if (!agent._abortControllersByTopic) agent._abortControllersByTopic = new Map();
    const _k = topicId || "_global";
    agent._abortControllersByTopic.set(_k, controller);
    // [2026-11-22 12:58 row 80 DIAGNOSTIC] Who owns each topic slot, and what kind of run is it. Without this line a
    // preempt looked identical whether it killed a stale background run (correct) or the turn that had just started
    // from the user's message (the bug). One line per register; costs nothing when idle.
    // [2026-11-22 Charles] Body moved to module scope _traceAbortRegister below:
    // w1110-a57 forbids console.* inside registerTopicAbort (zero-behaviour-change
    // guard), and the inner `catch { /* comment */ }` was a NEW empty site on the
    // silent-catch ratchet. Same one line per register, now owned + self-bounded.
    _traceAbortRegister(_k, meta, controller);
    // [E2 USER-PREEMPT 2026-10-29] Remember WHAT kind of run owns each controller.
    // A user message must be able to kill background work (source: "scheduled" —
    // AME mission units, scheduled tasks) without touching another human turn.
    if (meta && meta.source) {
      if (!agent._abortMetaByTopic) agent._abortMetaByTopic = new Map();
      agent._abortMetaByTopic.set(_k, { source: meta.source });
    }
  } catch (e) {
    _abortWarn(
      "register:" + (topicId || "_global"),
      "register tracking failed (best-effort, run continues): " + emsg(e),
    );
  }
}

// [E2] Is the given topic's in-flight run BACKGROUND work (not a human turn)?
function isBackgroundTopic(agent, topicId) {
  try {
    const meta = agent._abortMetaByTopic && agent._abortMetaByTopic.get(topicId || "_global");
    return !!(meta && meta.source === "scheduled");
  } catch (_) {
    return false;
  }
}

// [E2 USER-PREEMPT 2026-10-29] Kill every in-flight BACKGROUND run so the user's
// message gets the process + provider budget immediately.
//
// WHY: the per-topic serial queue means a message typed while an AME mission unit
// or a scheduled task is running just waits — the user experiences "no response".
// Background work is resumable (unit parks, scheduler retries later); a human
// waiting at the keyboard is not. Human-to-human turns are NEVER touched here:
// only controllers whose registered source is "scheduled".
// Returns the number of runs aborted (0 when nothing background is in flight).
function abortBackgroundRuns(agent, reason = "user-preempt") {
  let killed = 0;
  try {
    if (!agent._abortControllersByTopic) return 0;
    for (const [topicId, controller] of [...agent._abortControllersByTopic.entries()]) {
      if (!isBackgroundTopic(agent, topicId)) continue;
      try {
        console.warn("[SDK:Agent] 🛑 Scoped abort (" + topicId + "):", reason);
        // [2026-11-22 13:00 row 80 DIAGNOSTIC] Name the controller being killed. The question that decides the fix is
        // whether this is the STALE background run or the run that the newest user message just started; without the
        // id nobody can tell those apart from the log.
        // [2026-11-22 Charles] same one-owner rule as register: tracing lives in
        // a module-scope emitter whose own failure path is a bounded log, not an
        // empty catch (silent-catch EMPTY sites may not grow).
        _traceAbortPreempt(topicId, controller);
        require("./abort-event").noteAbort(controller.signal, {
          reason,
          scope: topicId,
          source: "agent.abort.background",
        });
        controller.abort(reason);
        killed += 1;
      } catch (err) {
        // A controller that cannot abort is a real defect signal — report it, but
        // never let it stop the sweep (the next background run must still die).
        console.warn("[SDK:Agent] abort() threw for topic " + topicId + ":", err && err.message);
      }
      agent._abortControllersByTopic.delete(topicId);
      if (agent._abortMetaByTopic) agent._abortMetaByTopic.delete(topicId);
    }
  } catch (err) {
    // Preemption must never break message intake: log, keep the message flowing.
    console.warn("[SDK:Agent] background preempt sweep failed:", err && err.message);
  }
  return killed;
}

function abortRun(agent, reason = "user-abort") {
  // P5 SCOPED-ABORT: accept object form {reason, topicId} — kill only that topic's run
  const _obj = reason && typeof reason === "object" ? reason : null;
  const _topicFilter = _obj ? _obj.topicId : null;
  const _r = _obj ? _obj.reason || "user-abort" : reason;
  if (_topicFilter) {
    let killed = false;
    if (agent._abortControllersByTopic && agent._abortControllersByTopic.has(_topicFilter)) {
      const _ctrl = agent._abortControllersByTopic.get(_topicFilter);
      console.warn("[SDK:Agent] 🛑 Scoped abort (" + _topicFilter + "):", _r);
      require("./abort-event").noteAbort(_ctrl.signal, {
        reason: _r,
        scope: _topicFilter,
        source: "agent.abort.scoped",
      });
      try {
        _ctrl.abort(_r);
      } catch (e) {
        _abortWarn(
          "reabort:" + _topicFilter,
          "re-abort on settled controller (non-fatal, entry still deleted): " + emsg(e),
        );
      }
      agent._abortControllersByTopic.delete(_topicFilter);
      if (agent._abortMetaByTopic) agent._abortMetaByTopic.delete(_topicFilter);
      killed = true;
    }
    return killed;
  }
  if (agent._activeAbortController) {
    console.warn("[SDK:Agent] 🛑 Abort triggered:", _r);
    // [P3-241] Record the reason BEFORE the controller call: abort() on an
    // already-aborted controller is a no-op, so signal.reason keeps the FIRST
    // value and a later smart-merge would be credited to an earlier user-stop.
    require("./abort-event").noteAbort(agent._activeAbortController.signal, {
      reason: _r,
      scope: "global",
      source: "agent.abort.global",
    });
    agent._activeAbortController.abort(_r);
    agent._activeAbortController = null;
    try {
      if (agent._abortControllersByTopic) agent._abortControllersByTopic.clear();
    } catch (e) {
      _abortWarn("clear", "map clear after global abort (non-fatal, signal already propagated): " + emsg(e));
    }
    if (agent._abortMetaByTopic) agent._abortMetaByTopic.clear();
    return true;
  }
  return false;
}

module.exports = { abortRun, registerTopicAbort, abortBackgroundRuns, isBackgroundTopic };
