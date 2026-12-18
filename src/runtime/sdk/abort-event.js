/**
 * abort-event.js — [P3-241 2026-11-22] The abort reason travels with the EVENT.
 *
 * THE DEFECT (measured on :9280, main 0ea305d90):
 *   Tokens prompt 50289 / completion 1032  (turn N finished)
 *   +6s  [ToolExecutor] ABORT GATE: list_directory blocked — reason=user_stop
 *        (user-initiated)
 *   and the user was told "Stopped — this turn was cancelled before the step
 *   could run." Nobody pressed Stop.
 *
 * WHY IT HAPPENED — three shared-state defects of the same class:
 *
 *  1. FIRST-WRITE-WINS REASON. `AbortController.abort(x)` on an already-aborted
 *     controller is a NO-OP: `signal.reason` keeps the FIRST value forever. So
 *     `yar.abort({reason:"smart-merge"})` (relay-receivemessage-methods.js:376)
 *     cannot overwrite a reason an earlier abort put there — the merge is
 *     credited to whoever aborted first, e.g. "user-stop" from a previous turn.
 *     The gate then reports user_stop for a merge pre-empt.
 *
 *  2. NEVER-CLEARED SLOT. `toolExecutor._abortSignal` is written by
 *     setAbortSignal() at run START and never again (grep: one call site). A
 *     finished turn therefore leaves its signal — possibly aborted — sitting in
 *     the shared slot, and every tool call that runs OUTSIDE the SDK stream
 *     binding (engine._callProvider's own tool loop, post-turn continuations,
 *     directly-called executeTool) reads it and is blocked by an abort that
 *     belongs to a turn that is over.
 *
 *  3. LONG-LIVED TOPIC CONTROLLER. `_abortControllersByTopic` is only cleaned
 *     on abort (scoped-abort.js:98/109) — never on run completion. A merge
 *     targeting the last finished turn's topic aborts that finished run's
 *     controller, which is often the very signal in the slot above.
 *
 * THE FIX: an abort fact is recorded per signal (latest wins, with setter and
 * timestamp), and the gate consults the recorded EVENT for the signal it is
 * about to trust — never the immutable `signal.reason`, and never a slot whose
 * owning run has already ended.
 *
 * CONTRACT
 *  • `reasonFor(signal)` returns the LATEST abort event's reason, falling back
 *    to `signal.reason` only when no event was recorded for that signal.
 *  • Every recorded event carries `source` (which code path aborted) and `at`
 *    (ms epoch) so main.log can attribute the block to a setter.
 *  • Bounded memory: a WeakMap (signal-keyed, GC'd with the signal) plus a
 *    20-entry ring for instrumentation — no unbounded growth per app session.
 */
"use strict";

const RING_MAX = 20;

/** @type {WeakMap<object, object>} latest abort event per AbortSignal */
const _latest = new WeakMap();
/** @type {Array<object>} bounded instrumentation ring, oldest first */
const _ring = [];
let _seq = 0;

/**
 * Record that `signal` was aborted with `reason` by `source`.
 *
 * Called by EVERY abort path in the same class (global abort, per-topic scoped
 * abort, background pre-empt sweep) so a later abort always owns the reason —
 * including the case where the controller was already aborted and
 * `AbortController.abort()` itself became a no-op.
 *
 * @param {AbortSignal|object|null} signal
 * @param {{reason?:*, scope?:string, source?:string}} meta
 * @returns {object|null} the recorded event
 */
function noteAbort(signal, meta = {}) {
  if (!signal || typeof signal !== "object") return null;
  const reason = meta.reason === undefined || meta.reason === null ? "" : meta.reason;
  const event = {
    seq: ++_seq,
    reason,
    text: String(reason && reason.message !== undefined ? reason.message : reason),
    scope: meta.scope || "global",
    source: meta.source || "unknown",
    at: Date.now(),
  };
  try {
    _latest.set(signal, event);
  } catch (e) {
    // A non-extensible/foreign signal must never break the abort itself, but a
    // silent swallow here would hide "reason not recorded" — the exact blind
    // spot this module exists to close. Bounded trail, never a throw.
    if (process.env.YOY_DEBUG) {
      console.warn("[abort-event] noteAbort could not record reason:", (e && e.message) || e);
    }
    return event;
  }
  _ring.push(event);
  if (_ring.length > RING_MAX) _ring.shift();
  return event;
}

/**
 * The latest abort event recorded for this signal, or null.
 * @param {AbortSignal|object|null} signal
 * @returns {object|null}
 */
function eventFor(signal) {
  if (!signal || typeof signal !== "object") return null;
  try {
    return _latest.get(signal) || null;
  } catch (_) {
    return null;
  }
}

/**
 * The reason to ATTRIBUTE this signal's abort to.
 *
 * Latest recorded event first — `signal.reason` is immutable after the first
 * abort, so trusting it alone is what credited a smart-merge pre-empt to an
 * earlier "user-stop".
 *
 * @param {AbortSignal|object|null} signal
 * @returns {*}
 */
function reasonFor(signal) {
  const event = eventFor(signal);
  if (event && event.reason !== undefined && event.reason !== null && event.reason !== "") {
    return event.reason;
  }
  return signal ? signal.reason : undefined;
}

/**
 * Bounded read of the instrumentation ring (oldest first). Each entry carries
 * {seq, reason, text, scope, source, at} — the "setter + timestamp per reason"
 * the attribution log needs.
 * @returns {Array<object>}
 */
function recentAborts() {
  return _ring.slice();
}

/** Test-only: clear the ring and the sequence counter. Signals are GC'd. */
function _resetAbortEvents() {
  _ring.length = 0;
  _seq = 0;
}

module.exports = { noteAbort, eventFor, reasonFor, recentAborts, _resetAbortEvents };
