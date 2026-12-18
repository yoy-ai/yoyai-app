/**
 * cdp-evaluate-guard.js — [BU-gap U7] G4 per-evaluate timeout race (additive)
 * ─────────────────────────────────────────────────────────────────────
 * BU mirror: repl/worker.py — a hung cell is killed via a child process so a
 * stuck page.evaluate can never lock the run. YOY's evaluate calls are
 * in-process, so the additive answer is NOT process isolation (too invasive
 * for this pass) but a bounded race: the caller waits at most
 * DEFAULT_EVAL_TIMEOUT_S for the evaluation to settle and gets a typed
 * EVAL_TIMEOUT error instead of an eternal hang.
 *
 * CRITICAL correctness note: Promise.race's loser stays pending forever by
 * design — we attach a noop catch to the losing promise so a later rejection
 * can never surface as an unhandledRejection (which would crash the app),
 * and the timer is ALWAYS cleared on settle (success, reject, factory-throw).
 *
 * Zero-touch: cdp-session.js remains byte-identical; adoption is a follow-up
 * for its owner (documented in the BU-gap ledger).
 *
 * Contract:
 *   withEvaluateTimeout(factory, {timeoutS=20, label}) → Promise<result>
 *     rejects {code:"EVAL_TIMEOUT", label, timeoutS}
 *     rejects {code:"EVAL_FACTORY_ERROR", cause} on sync factory throw
 *   DEFAULT_EVAL_TIMEOUT_S = 20  (BU mirror CDP_TIMEOUT_S)
 *   __guardStats() → {armed, settled, timeouts}
 *   __activeTimers() → number of live race timers (0 when idle)
 */

const DEFAULT_EVAL_TIMEOUT_S = 20; // BU mirror: CDP_TIMEOUT_S=20 — 30s/60s makes every stall cost more (v1b: 114 hard timeouts)

const _stats = { armed: 0, settled: 0, timeouts: 0 };
const _liveTimers = new Set();

function makeTimeoutError(label, timeoutS) {
  const e = new Error(`evaluate timed out after ${timeoutS}s — label: ${label || "unlabeled"}`);
  e.code = "EVAL_TIMEOUT";
  e.label = label || "unlabeled";
  e.timeoutS = timeoutS;
  return e;
}

/**
 * Race an evaluation factory against a bounded timer.
 * @param {() => Promise<any>|any} factory — called once, inside try/catch
 * @param {{timeoutS?:number, label?:string}} [opts]
 * @returns {Promise<any>}
 */
async function withEvaluateTimeout(factory, opts) {
  const o = opts && typeof opts === "object" ? opts : {};
  let timeoutS = Number(o.timeoutS);
  if (!Number.isFinite(timeoutS) || timeoutS <= 0) timeoutS = DEFAULT_EVAL_TIMEOUT_S;
  const label = String(o.label || "unlabeled");

  _stats.armed += 1;

  let innerPromise;
  try {
    innerPromise = Promise.resolve(typeof factory === "function" ? factory() : factory);
  } catch (cause) {
    _stats.settled += 1;
    const e = new Error(`evaluate factory threw synchronously — label: ${label}`);
    e.code = "EVAL_FACTORY_ERROR";
    e.label = label;
    e.cause = cause;
    return Promise.reject(e);
  }

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      _liveTimers.delete(timer);
      _stats.settled += 1;
      _stats.timeouts += 1;
      // the loser must never become an unhandled rejection — noop catch
      Promise.resolve(innerPromise).then(
        () => {},
        () => {},
      );
      reject(makeTimeoutError(label, timeoutS));
    }, timeoutS * 1000);
    _liveTimers.add(timer);

    Promise.resolve(innerPromise).then(
      (value) => {
        if (!_liveTimers.has(timer)) return; // timeout already won the race
        clearTimeout(timer);
        _liveTimers.delete(timer);
        _stats.settled += 1;
        resolve(value);
      },
      (reason) => {
        if (!_liveTimers.has(timer)) return; // timeout already won the race
        clearTimeout(timer);
        _liveTimers.delete(timer);
        _stats.settled += 1;
        reject(reason);
      },
    );
  });
}

function __guardStats() {
  return { ..._stats };
}

function __activeTimers() {
  return _liveTimers.size;
}

module.exports = { withEvaluateTimeout, DEFAULT_EVAL_TIMEOUT_S, __guardStats, __activeTimers };
