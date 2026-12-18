/**
 * turn-hard-deadline — the OUTERMOST stall net. Nothing above it.
 *
 * WHY (2026-12-06, Grace): a z.ai ETIMEDOUT window left a turn wedged for over three hours. Every inner guard had a
 * reason not to fire: the stream watchdog arms only after streamText() returns a stream (the hang was in fetch),
 * the per-fetch AbortSignal is 10 min and the AI SDK re-issues the fetch, and the provider wrapper logs retries but
 * does not own the turn. The turn produced zero Step lines and was killed only by the machine rebooting.
 *
 * This timer does not care WHERE the turn is stuck. It arms at turn start, resets on every finished step, and when it
 * expires it aborts the run's own controller — which is the signal the existing cascade already understands (#960),
 * so the turn fails over or reports instead of hanging. Pure core so the rule is pinnable.
 */
"use strict";

const DEFAULT_HARD_DEADLINE_MS = 25 * 60 * 1000; // generous vs. legit long thinking turns + tool runs
const ABORT_REASON = "turn_hard_deadline";

/**
 * @param {{deadlineMs?:number, abort:(reason:string)=>void, now?:()=>number, isBusy?:()=>boolean}} p
 * @returns {{arm:Function, touch:Function, disarm:Function, state:()=>object}}
 */
function createTurnDeadline(p) {
  const o = p || {};
  const deadlineMs = Number.isFinite(o.deadlineMs) && o.deadlineMs > 0 ? o.deadlineMs : DEFAULT_HARD_DEADLINE_MS;
  const abort = typeof o.abort === "function" ? o.abort : () => {};
  const now = typeof o.now === "function" ? o.now : Date.now;
  // [2026-12-06 Boss doctrine] Nothing may stop a turn that is DOING WORK. A tool run may legitimately take 30 min
  // (Boss 2026-11-02), so the deadline defers instead of firing while one is in flight. It only ever fires when the
  // turn has produced no finished step AND nothing is running — a genuine stall, which is the only thing this net is
  // for. deadlineMs <= 0 disables it entirely.
  const isBusy = typeof o.isBusy === "function" ? o.isBusy : () => false;
  let timer = null;
  let armedAt = 0;
  let lastTouch = 0;
  let fired = false;
  let _abortFailures = 0; // census-visible: a firing deadline whose abort throws is not silent
  let deferredByBusy = 0;

  function clear() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }
  function schedule() {
    clear();
    timer = setTimeout(() => {
      timer = null;
      if (fired) return;
      if (deadlineMs <= 0) return; // disabled
      if (isBusy()) {
        // work is in progress — defer, never abort. Re-check on the normal cadence.
        deferredByBusy++;
        schedule();
        return;
      }
      fired = true;
      try {
        abort(ABORT_REASON);
      } catch (e) {
        // best-effort: a throwing abort callback must not escape the timer, but silence here would mean the deadline
        // fired and nothing happened with no trace. Counted, and said once at debug level.
        _abortFailures += 1;
        if (_abortFailures === 1) {
          console.debug("[turn-deadline] abort callback threw (counted): " + ((e && e.message) || e));
        }
      }
    }, deadlineMs);
    if (timer && typeof timer.unref === "function") timer.unref();
  }
  return {
    arm() {
      armedAt = now();
      lastTouch = armedAt;
      fired = false;
      schedule();
    },
    touch() {
      if (!armedAt || fired) return;
      lastTouch = now();
      schedule();
    },
    disarm() {
      clear();
      armedAt = 0;
    },
    state() {
      return {
        armed: !!armedAt,
        fired,
        deferredByBusy,
        abortFailures: _abortFailures,
        elapsedMs: armedAt ? now() - armedAt : 0,
        sinceTouchMs: lastTouch ? now() - lastTouch : 0,
      };
    },
  };
}

module.exports = { createTurnDeadline, DEFAULT_HARD_DEADLINE_MS, ABORT_REASON };
