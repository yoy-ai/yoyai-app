"use strict";
/**
 * Provider-request lifecycle — the "provider accepted the request" signal.
 *
 * Why (2026-12-12, David): a turn died with "zero activity for 243s (waiting on
 * model)" while the provider was still working on it. Nothing between the HTTP
 * request leaving and the model's FIRST CHUNK told either stall timer that the
 * call was alive, so a slow thinking turn was judged by the same 240 s / 300 s
 * limits as a dead socket, killed, and re-dispatched — the user waited 35 minutes
 * for one error line (keep-alive.out, 06:57:28Z and 07:17:46Z).
 *
 * This module owns ONE fact: "is there an HTTP request in flight for this run
 * that has not yet answered?". It does not abort, retry, time out or log — the
 * existing timers in stream-timers-consume.js decide what a wait means. It only
 * records that a request is open and tells the run's own listener when that
 * changes.
 *
 * Keying. agent-run-inner.js creates one AbortController per run and hands its
 * signal to streamText as abortSignal; the AI SDK passes that same signal object
 * straight through to the custom fetch (measured on ai@6.0.141 for
 * openai-chat, openai-responses, anthropic and google). The signal is therefore
 * a per-run identity we already have, so the registry is keyed by the signal
 * object — no ids to thread through provider factories.
 *
 * Hard rules:
 *  - NEVER throw into the fetch path. Every entry point runs through _safe(): a
 *    bookkeeping bug reads as "nothing happened" and is COUNTED (faults()), so a
 *    swallowed fault is visible instead of silent.
 *  - NEVER keep a request open after settle: begin/end are balanced, and a run
 *    that ends with requests still open is released by releaseRun().
 *  - No signal (tests, other callers) => no tracking, callers see "nothing open".
 */

// Requests in flight, per run signal. Value = count of open requests.
const _open = new Map();
// Per-run listeners, told when a request of that run begins or settles.
const _listeners = new WeakMap(); // signal -> Set<fn>
let _faults = 0; // a bookkeeping fault: counted, never thrown into a provider call
let _listenerFaults = 0; // a listener that threw: counted and evicted

function _isSignal(x) {
  return Boolean(x) && typeof x === "object" && typeof x.aborted === "boolean";
}

function _notify(signal, phase) {
  const set = _listeners.get(signal);
  if (!set) return;
  for (const fn of Array.from(set)) {
    try {
      fn(phase);
    } catch (e) {
      // Observable, not silent: a listener that throws is counted, logged once and
      // dropped so it cannot poison every later request of the same run.
      _listenerFaults++;
      set.delete(fn);
      console.warn(`[provider-request-lifecycle] listener threw and was dropped — ${(e && e.message) || e}`);
    }
  }
}

/** Runs fn. On a fault the fallback is returned and the fault is counted. */
function _safe(fn, fallback) {
  try {
    return fn();
  } catch (_e) {
    _faults++;
    return fallback;
  }
}

/**
 * A provider request is leaving. Call right before fetch().
 * @returns {object} ticket — pass it back to end(); opaque, may be null.
 */
function begin(url, init) {
  return _safe(() => {
    const s = init && init.signal;
    const signal = _isSignal(s) ? s : null;
    if (!signal || signal.aborted) return null;
    const n = _open.get(signal) || 0;
    _open.set(signal, n + 1);
    if (n === 0) _notify(signal, "begin"); // first request of this run opened
    return { signal, live: true };
  }, null);
}

/** The request settled (headers arrived, or it threw). Balanced with begin(). */
function end(ticket) {
  return _safe(() => {
    if (!ticket || !ticket.live) return undefined;
    ticket.live = false;
    const signal = ticket.signal;
    const n = _open.get(signal) || 0;
    if (n <= 1) {
      _open.delete(signal);
      _notify(signal, "end"); // the run has no request open any more
    } else {
      _open.set(signal, n - 1);
    }
    return undefined;
  }, undefined);
}

/** True while at least one request of this run is open. Never throws. */
function hasOpenRequest(signal) {
  return _safe(() => _isSignal(signal) && (_open.get(signal) || 0) > 0, false);
}

function openCount(signal) {
  return _safe(() => (_isSignal(signal) ? _open.get(signal) || 0 : 0), 0);
}

/**
 * Be told when a request of this run opens ("begin") and when the run's last open
 * request settles ("end"). Returns an unsubscribe function; always safe to call.
 */
function onRequestEvent(signal, fn) {
  return _safe(
    () => {
      if (!_isSignal(signal) || typeof fn !== "function") return () => {};
      let set = _listeners.get(signal);
      if (!set) {
        set = new Set();
        _listeners.set(signal, set);
      }
      set.add(fn);
      return () => {
        _safe(() => {
          const s = _listeners.get(signal);
          if (!s) return undefined;
          s.delete(fn);
          if (s.size === 0) _listeners.delete(signal);
          return undefined;
        }, undefined);
      };
    },
    () => {},
  );
}

/** Drop every record of a run. Idempotent; safe on an aborted signal. */
function releaseRun(signal) {
  return _safe(() => {
    if (_isSignal(signal)) _open.delete(signal);
    return undefined;
  }, undefined);
}

/** How many faults were swallowed since start (or the last reset). Never throws. */
function faults() {
  return { faults: _faults, listenerFaults: _listenerFaults };
}

function _resetForTests() {
  _open.clear();
  _faults = 0;
  _listenerFaults = 0;
}

module.exports = {
  begin,
  end,
  faults,
  hasOpenRequest,
  onRequestEvent,
  openCount,
  releaseRun,
  signalOf: (init) => _safe(() => _isSignal(init && init.signal), false) && init.signal,
  _resetForTests,
};
