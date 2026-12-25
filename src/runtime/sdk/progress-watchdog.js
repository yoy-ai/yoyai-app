"use strict";
/**
 * No-progress watchdog — extracted verbatim-from-semantics out of agent.js (AME C386).
 *
 * WHY (original rationale, preserved):
 * The stream-idle timer is CLEARED during tool execution, so a hung tool or a frozen
 * event loop left NO guard at all — the "agent stuck mid-task, typing forever"
 * regression. This watchdog covers the gap: it aborts only after ZERO observable progress
 * (no chunk, no tool start, no tool result, no step boundary) for the tier's threshold —
 * 240 s while waiting on the model, 30 min while a tool runs.
 * Any activity resets it, so legit long tasks (tools streaming results every few
 * seconds) NEVER trip it.
 *
 * COLD PATH ONLY — created once per run() invocation, ticks every 30s.
 * The handle must NEVER be nulled by callers: the error path disarms the watchdog
 * BEFORE the catch block reads isStalled().
 */

// [Boss directive 2026-11-02 21:21] 10 min → 30 min, and cost is NOT a reason to
// abort. Boss: "用電對於我哋嚟講好少錢… 唔好 set 嗰個 limit… 只記錄，多過 30 分鐘上限".
// The watchdog still exists because total silence for half an hour means the run
// is dead, not busy — but it is now a last-resort ceiling, not a budget meter.
// Every trip logs one WARN line naming the phase, so an audit can always tell
// what went quiet (P3-139). Nothing in this file counts actions, tokens or spend.
// [2026-12-24] busy (tool running) 30 min → 2 h: long research jobs legitimately run
// for hours (Boss: 唔應該自己斷). A genuinely hung tool is the only thing this catches.
const DEFAULT_NO_PROGRESS_MS = 7200000; // 2 h true stall
// [P0 2026-10-28] Two-tier stall thresholds. A model round trip that never
// produces a byte is NOT the same as a long shell/tool run:
//   idle  — no tool in flight: total silence means the provider call is
//           wedged (z.ai under 429 load regularly sits silent 2-3 min before
//           first token on 100k+ context thinking turns). [#960 2026-10-31]
//           Raised 90 s → 240 s: at 90 s we were killing LEGIT thinking-model
//           TTFT waits, and the abort never cascaded (see agent.js #960) so
//           users saw dead turns + "reply continue". The 2026-10-28 symptom
//           ("3-6 min of nothing") is covered by the #960 abort-cascade in
//           agent.js: a genuinely wedged call now fails over to a sibling key
//           at 240 s instead of hanging to 600 s.
//   busy  — a tool is executing: 30 min (Boss directive 2026-11-02). Tools have
//           their own caps; a stall timer must never be the thing that kills real
//           work, and spend is not a reason to abort.
// [W1217 2026-12-17] 240s -> 600s: 4 min of silence still killed legitimate
// thinking-model TTFT waits on long-context turns (z.ai 429 load sits 2-3 min).
// Still a stall ceiling, not a budget: a truly wedged call fails over at 10 min.
// [2026-12-24] waiting-on-model silence 10 min → 30 min (long reasoning / big prompts).
const DEFAULT_IDLE_NO_PROGRESS_MS = 1800000;
const DEFAULT_INTERVAL_MS = 15000;

/**
 * @param {object} opts
 * @param {number} [opts.noProgressMs] stall threshold (default 1800000 = 30 min)
 * @param {number} [opts.idleNoProgressMs] stall threshold when no tool is running (default 240000)
 * @param {Function} [opts.isBusy] returns true while a tool is executing
 * @param {number} [opts.intervalMs] poll interval (default 15000)
 * @param {{warn: Function}} opts.logger   logger with .warn()
 * @param {Function} opts.onStall          invoked once, when the threshold trips
 */
function createProgressWatchdog(opts) {
  const o = opts || {};
  const noProgressMs = o.noProgressMs == null ? DEFAULT_NO_PROGRESS_MS : o.noProgressMs;
  const idleNoProgressMs = o.idleNoProgressMs == null ? Math.max(DEFAULT_IDLE_NO_PROGRESS_MS, 0) : o.idleNoProgressMs;
  const isBusy = typeof o.isBusy === "function" ? o.isBusy : () => false;
  const intervalMs = o.intervalMs == null ? DEFAULT_INTERVAL_MS : o.intervalMs;
  const logger = o.logger;
  const onStall = o.onStall;

  let timer = null;
  let lastProgressAt = 0;
  let stalled = false;
  let stallPhase = null; // [#960-d] "idle" | "busy" — which tier tripped; read by the catch island
  let busyProbeWarned = false;

  /** Mark observable activity (chunk/tool start/tool result/step boundary). */
  function beat() {
    lastProgressAt = Date.now();
  }

  /** Idempotent teardown. Does NOT clear `stalled` — the catch block still needs it. */
  function disarm() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  /** Arm the interval. Beats once first so a zero timestamp can never trip it. */
  function arm() {
    beat();
    timer = setInterval(() => {
      let busy = false;
      try {
        busy = Boolean(isBusy());
      } catch (e) {
        // A throwing isBusy() must not kill the watchdog, but it must not vanish
        // either (silent-catch ratchet, 2026-10-28) — report once, then treat as idle.
        if (!busyProbeWarned) {
          busyProbeWarned = true;
          logger.warn(`[SDK:Agent] ⚠️ Stall watchdog isBusy() threw (${e && e.message}) — treating as idle`);
        }
        busy = false;
      }
      const threshold = busy ? noProgressMs : idleNoProgressMs;
      if (Date.now() - lastProgressAt > threshold) {
        stalled = true;
        stallPhase = busy ? "busy" : "idle";
        logger.warn(
          `[SDK:Agent] 🐢 No-progress watchdog — zero activity for ${Math.round((Date.now() - lastProgressAt) / 1000)}s (${busy ? "tool running" : "waiting on model"}), aborting with graceful message`,
        );
        if (typeof onStall === "function") onStall();
        disarm();
      }
    }, intervalMs);
    return timer;
  }

  return {
    beat: beat,
    arm: arm,
    disarm: disarm,
    isStalled: function () {
      return stalled;
    },
    /** [#960-d] "idle" | "busy" | null — which tier tripped the last stall. */
    getStallPhase: function () {
      return stallPhase;
    },
    getLastProgressAt: function () {
      return lastProgressAt;
    },
    hasTimer: function () {
      return timer !== null;
    },
  };
}

module.exports = {
  createProgressWatchdog,
  DEFAULT_NO_PROGRESS_MS,
  DEFAULT_IDLE_NO_PROGRESS_MS,
  DEFAULT_INTERVAL_MS,
};
