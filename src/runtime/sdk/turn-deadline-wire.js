/**
 * turn-deadline-wire — host-thin entry for the turn-level hard deadline.
 *
 * agent-run-inner.js is line-ratcheted (r185 G4 / r196 S8: host <= 960). The deadline itself is pure and lives in
 * turn-hard-deadline.js; this module owns the WIRING so the host pays a handful of lines instead of seventeen.
 * Same shape as step-budget-hint.js (appendStepBudgetHint) and stream-timers-consume.js (beatProgress).
 */
"use strict";

const { createTurnDeadline } = require("./turn-hard-deadline");

// The pre-stream window only: connect + first response. A fetch that takes longer than this is dead (the per-fetch
// AbortSignal is 10 min, so this is the outer bound for the same window, not a cap on the turn).
// [2026-12-24] pre-stream silence 10 min → 20 min (big upload + deep thinking).
const DEFAULT_MS = 20 * 60 * 1000;
let _warnFailures = 0; // census-visible accounting for the two best-effort catches below
let _abortFailures = 0;

/**
 * Arm the deadline for this run. Returns the deadline handle (also stored on `holder._turnDeadline`).
 * @param {{holder:object, taskAbort:AbortController, logger:object}} p
 */
function armTurnDeadline({ holder, taskAbort, logger, isBusy }) {
  const ms = Number(process.env.YOY_TURN_HARD_DEADLINE_MS) || DEFAULT_MS;
  const d = createTurnDeadline({
    deadlineMs: ms,
    isBusy: typeof isBusy === "function" ? isBusy : () => false,
    abort: (reason) => {
      try {
        logger?.warn?.(
          `[SDK:Agent] ⏱️ ${reason} — no finished step for ${Math.round(ms / 60000)} min; aborting so the cascade can take over`,
        );
      } catch (e) {
        // expected: a throwing logger must never stop the abort — counted, never silent
        _warnFailures = (_warnFailures || 0) + 1;
      }
      try {
        if (taskAbort && taskAbort.signal && !taskAbort.signal.aborted) taskAbort.abort(reason);
      } catch (e) {
        // expected: abort() on a settled controller — the turn is over either way
        _abortFailures = (_abortFailures || 0) + 1;
        logger?.debug?.(`[SDK:Agent] turn-deadline abort failed: ${e && e.message}`);
      }
    },
  });
  d.arm();
  holder._turnDeadline = d;
  return d;
}

/**
 * A finished step means the stream is flowing: the pre-stream window is over and stream-timers-consume owns stall
 * detection from here (idle 240 s / busy 30 min). Disarm rather than extend — a long generation or a long tool run must
 * never meet a turn-level clock (Boss doctrine: nothing stops work in progress).
 */
function touchTurnDeadline(holder) {
  if (holder && holder._turnDeadline) holder._turnDeadline.disarm();
}

/** The turn is over (success, error or cascade). Safe on a null holder; idempotent. */
function disarmTurnDeadline(holder) {
  if (holder && holder._turnDeadline) {
    holder._turnDeadline.disarm();
    holder._turnDeadline = null;
  }
}

/**
 * The stream object arrived. From here stream-timers-consume owns stall detection (idle 240 s / busy 30 min), so this
 * net steps aside — a long generation or a long tool run must never meet a turn-level clock.
 */
function streamStartedTurnDeadline(holder) {
  disarmTurnDeadline(holder);
}

module.exports = {
  armTurnDeadline,
  touchTurnDeadline,
  disarmTurnDeadline,
  streamStartedTurnDeadline,
  _counters: () => ({ warn: _warnFailures, abort: _abortFailures }),
};
