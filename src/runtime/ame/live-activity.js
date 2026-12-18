"use strict";
/**
 * AME Live Activity Feed (production) — W36 (P2 + P3)
 *
 * PURPOSE — Boss-verified UX gap:
 *   `_runMissionUnit` called `yar.run({ text })` with NO onStream/onStep, so
 *   every mission unit was a black box — the user saw nothing until the unit
 *   ended, then only a brief progress card. Boss wants the chatroom to show the
 *   REAL backend LLM work (what it reads, thinks, does) live — like the normal
 *   chat stream — so the user can monitor direction and catch a wrong turn
 *   early, instead of a bare "Session 3 · 5/12" tick.
 *
 * W36 additions (production hardening):
 *   P2 — IDENTITY + PERSISTENCE
 *        * `agentName` puts the agent's name in the opening header so the
 *          bubble reads like the agent talking, not an anonymous system card.
 *        * `appendMissionActivity()` = pure helper the relay uses to persist the
 *          finished unit into the topic history, so the work survives a restart
 *          and can be scrolled back (previously display-only → lost).
 *   P3 — THROTTLE + DEDUP + DETAIL
 *        * `throttleMs` coalesces rapid chunks into one IPC send (default 0 =
 *          immediate, backward compatible). Relay passes 80ms in production so a
 *          long mission can't flood the renderer with hundreds of IPC calls.
 *        * Consecutive identical tool-activity lines are collapsed (a model that
 *          re-reads the same file 20x emits one line, not twenty).
 *        * `detail: "brief" | "verbose"` — brief (default) shows tool names
 *          only; verbose additionally shows step numbers.
 *
 * GUARANTEES (production-safe):
 *   - Presentation only: no mission-state mutation.
 *   - Never throws into the mission loop (every sink call is guarded).
 *   - Display-only: streaming adds ZERO extra LLM tokens.
 *   - Leak-safe by construction: the agent's `_runInner` already wraps onStream
 *     with internal-memory leak protection at the top of the run, so anything
 *     this feed forwards is already sanitised.
 */

const MISSION_ACTIVITY_KIND = "mission";
const DEFAULT_THROTTLE_MS = 0; // backward compatible: emit immediately
const DEFAULT_DETAIL = "brief";

/** Normalise the detail mode. Anything unknown falls back to brief (cheapest). */
function _normDetail(mode) {
  return String(mode || "").toLowerCase() === "verbose" ? "verbose" : DEFAULT_DETAIL;
}

// ── Option + presentation owners (module scope) ────────────────────────
// These leaf decisions used to live inside createLiveActivityFeed, which is a
// closure-heavy factory: every `typeof` guard and every ternary there counted
// against one function's cognitive complexity while adding no behaviour. Each
// one now has exactly one owner here, so the factory reads as wiring only.
// Semantics are verbatim — same coercions, same defaults, same strings.

/** A single shared no-op so option coercion never mints a function per call. */
function _noop() {}

/** Coerce a callback option to a callable sink (single owner for all four). */
function _optFn(fn) {
  return typeof fn === "function" ? fn : _noop;
}

/**
 * Coerce a string option: trimmed value, or `fallback` when absent/blank.
 * `fallback` "" = genuinely optional (title); non-empty = mandatory (agentName).
 */
function _optStr(value, fallback) {
  const s = typeof value === "string" ? value.trim() : "";
  return s || fallback;
}

/** Coerce the throttle window: only a finite positive number overrides the default. */
function _normThrottle(ms) {
  return Number.isFinite(ms) && ms > 0 ? Number(ms) : DEFAULT_THROTTLE_MS;
}

/** Opening header so the user sees WHO is working and on WHAT. */
function _headerLine(agentName, title) {
  return title ? "▶️ **" + agentName + "** · " + title + "\n\n" : "▶️ **" + agentName + "** working…\n\n";
}

/** Tool names for one step; absent step/toolsUsed reads as "nothing to report". */
function _toolNames(step) {
  const tools = (step && step.toolsUsed) || [];
  return tools.map((t) => String(t));
}

/** One deduped tool-activity line; verbose mode appends the step number. */
function _toolActivityLine(key, step, detail) {
  const suffix =
    detail === "verbose" && step && Number.isFinite(step.stepNumber) ? " (step " + step.stepNumber + ")" : "";
  return "\n\n🔧 " + key + suffix + "\n";
}

/** Final bubble text: caller-supplied text wins when it is non-empty. */
function _finalText(fullText, acc) {
  return typeof fullText === "string" && fullText.length ? fullText : acc;
}

/** Warn-once text for an observer that itself threw (bounded to 120 chars). */
function _observerFaultMessage(sinkName, e2) {
  return (
    "[AME] live-activity onSinkError observer fault (" +
    sinkName +
    ") — reporting degraded to stats only: " +
    String((e2 && e2.message) || e2).slice(0, 120)
  );
}

/**
 * Append one finished mission unit to a topic history array.
 * Pure + testable: mutates the given array, returns the appended entry.
 *
 * @param {Array} history  topic history array (mutated)
 * @param {object} entry   { text, streamId?, topicId?, missionId?, unitId?, title? }
 * @param {number} [now]   injectable clock for tests
 * @returns {object|null} the appended entry, or null when there is nothing to add
 */
function appendMissionActivity(history, entry = {}, now) {
  if (!Array.isArray(history)) return null;
  const text = typeof entry.text === "string" ? entry.text.trim() : "";
  if (!text) return null;
  const ts = typeof now === "number" ? now : Date.now();
  const row = {
    role: "assistant",
    channel: "ai",
    text,
    timestamp: ts,
    kind: MISSION_ACTIVITY_KIND,
  };
  if (entry.streamId) row.streamId = String(entry.streamId);
  if (entry.topicId) row.topicId = String(entry.topicId);
  if (entry.missionId) row.missionId = String(entry.missionId);
  if (entry.unitId) row.unitId = String(entry.unitId);
  if (entry.title) row.title = String(entry.title);
  history.push(row);
  return row;
}

/**
 * @param {object} opts
 * @param {(chunk:string, isFirst:boolean)=>void} [opts.sendChunk]  forward a text chunk
 * @param {(step:{streamId:string, stepNumber?:number, toolsUsed?:string[]})=>void} [opts.sendStep]
 * @param {(data:{streamId:string, fullText:string})=>void} [opts.sendDone]
 * @param {string} [opts.streamId]  stable per-unit stream id
 * @param {string} [opts.title]     unit title shown in the opening header
 * @param {string} [opts.agentName] agent identity shown in the header (default "YOY")
 * @param {string} [opts.topicId]   topic the stream belongs to (for the renderer)
 * @param {number} [opts.throttleMs] coalesce window for chunk IPC (0 = immediate)
 * @param {string} [opts.detail]    "brief" (default) | "verbose"
 * @returns {{onStream:Function, onStep:Function, finish:Function, dispose:Function, streamId:string, text:()=>string, stats:()=>object}}
 */
function createLiveActivityFeed(opts = {}) {
  const sendChunk = _optFn(opts.sendChunk);
  const sendStep = _optFn(opts.sendStep);
  const sendDone = _optFn(opts.sendDone);
  const onSinkError = _optFn(opts.onSinkError);
  const streamId = opts.streamId || "mission";
  const topicId = opts.topicId || null;
  const title = _optStr(opts.title, "");
  const agentName = _optStr(opts.agentName, "YOY");
  const detail = _normDetail(opts.detail);
  const throttleMs = _normThrottle(opts.throttleMs);

  let first = true;
  let acc = "";
  let closed = false;
  let warnedObserverFault = false;

  // ── P3 throttle state ────────────────────────────────────────────────
  let pending = "";
  let timer = null;
  let lastToolLine = "";
  // LaneB §5: sink errors were previously swallowed whole — observability only,
  // never a throw into the mission loop. onSinkError is an optional hook so the
  // relay can log/report IPC failures without this module growing a logger dep.
  const stats = { chunksIn: 0, chunksOut: 0, toolsSeen: 0, suppressed: 0, flushMs: throttleMs, sinkErrors: 0 };
  const _sinkErr = (sinkName, e) => {
    stats.sinkErrors += 1;
    try {
      onSinkError(sinkName, e);
    } catch (e2) {
      // [LaneB §5] the observer itself died — without this fallback the
      // observer fault would be invisible (the outer warn-once lives in the
      // observer we just lost). Warn once, never break the mission loop.
      if (!warnedObserverFault) {
        warnedObserverFault = true;
        try {
          console.warn(_observerFaultMessage(sinkName, e2));
        } catch (_) {
          /* console.warn unavailable — nothing left to try, stats stay truthful */
        }
      }
    }
  };

  const _rawEmit = (text) => {
    if (!text) return;
    try {
      sendChunk(text, first);
      stats.chunksOut += 1;
    } catch (e) {
      _sinkErr("sendChunk", e); // surfaced (LaneB §5) — still never throws upward
    }
    first = false;
  };

  const _flush = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (pending) {
      const out = pending;
      pending = "";
      _rawEmit(out);
    }
  };

  /**
   * Emit text honouring the throttle window.
   * throttleMs === 0 → synchronous emit (identical to pre-W36 behaviour).
   */
  const _emitText = (text) => {
    if (closed || !text) return;
    if (throttleMs <= 0) {
      _rawEmit(text);
      return;
    }
    pending += text;
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      _flush();
    }, throttleMs);
    if (timer && typeof timer.unref === "function") timer.unref();
  };

  // Opening header so the user sees WHO is working and on WHAT.
  const header = _headerLine(agentName, title);
  acc += header;
  _emitText(header);

  /** Forward the model's streaming text. */
  const onStream = (chunk) => {
    if (closed) return;
    if (chunk === null) return; // SDK done signal — the caller invokes finish()
    if (typeof chunk !== "string" || chunk.length === 0) return;
    stats.chunksIn += 1;
    acc += chunk;
    _emitText(chunk);
  };

  /** Forward per-step tool activity ("what it's reading/doing"). */
  const onStep = (step) => {
    if (closed) return;
    const names = _toolNames(step);
    if (!names.length) return;
    const key = names.join(", ");
    // P3 dedup: collapse consecutive identical activity (same file read 20x).
    if (key === lastToolLine) {
      stats.suppressed += 1;
      return;
    }
    lastToolLine = key;
    stats.toolsSeen += names.length;
    const line = _toolActivityLine(key, step, detail);
    acc += line;
    _emitText(line);
    try {
      sendStep({ streamId, topicId, stepNumber: step.stepNumber, toolsUsed: names, detail });
    } catch (e) {
      _sinkErr("sendStep", e); // surfaced (LaneB §5) — still never throws upward
    }
  };

  /** Finalise the bubble with the full markdown text (or whatever accumulated). */
  const finish = (fullText) => {
    if (closed) return;
    _flush(); // P3: never lose buffered text on finish
    closed = true;
    const out = _finalText(fullText, acc);
    try {
      sendDone({ streamId, topicId, fullText: out, meta: { agentName, detail, stats } });
    } catch (e) {
      _sinkErr("sendDone", e); // surfaced (LaneB §5) — still never throws upward
    }
  };

  /** Drop any pending timer without emitting (crash-safe cleanup). */
  const dispose = () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    pending = "";
    closed = true;
  };

  return {
    onStream,
    onStep,
    finish,
    dispose,
    streamId,
    text: () => acc,
    stats: () => ({ ...stats }),
  };
}

module.exports = {
  createLiveActivityFeed,
  appendMissionActivity,
  MISSION_ACTIVITY_KIND,
};
