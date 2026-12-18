/**
 * abort-gate.js — [P3-136 2026-10-31] Who actually stopped this tool?
 *
 * Extracted from ToolExecutor._executeToolCore's master abort gate so the
 * attribution logic (and its reasoning) lives in one testable place, and so
 * tool-executor.js stays inside its byte ceiling. The gate's behaviour is
 * unchanged: an aborted run still starts no new tool.
 *
 * LIVE EVIDENCE — fleet failure-log, 2026-10-31, 5 agents × 200 rows:
 *   Brian 56 / GraceRoy 40 / DavidParker 32 / HugoDay 20 = 148 rows (~18% of
 *   every failure row on the fleet, 28–30% on the two busiest agents) read the
 *   identical string "Task stopped by user."
 * Joining those rows against main.log by timestamp, most have NO abort line
 * within two minutes — and every real abort path in the SDK logs one
 * ("🛑 Abort triggered: user-stop", "🛑 Scoped abort (_home): smart-merge",
 * "Stream idle timeout — no data for 300s", watchdog stall). E.g. Brian
 * 2026-10-31T03:15:24.979Z shell_exec: nearest abort log is days earlier.
 *
 * WHY IT MATTERED:
 *  1. The gate discarded `AbortSignal.reason`, which agent.js already fills in
 *     (`_taskAbort.abort("stream_idle_timeout")`,
 *     `onStall: () => _taskAbort.abort("no_progress_watchdog")`). A watchdog
 *     stall was therefore reported to the MODEL as "the user stopped you" — and
 *     the model then tells the Boss "you stopped me" about something no human
 *     did.
 *  2. The gate logged at `debug`, which production agents do not write, so the
 *     abort source was untraceable in main.log — the reason those 148 rows sat
 *     unattributed in the fleet audit.
 *  3. Failure-log analytics counted runtime give-ups as human stops, hiding real
 *     stalls behind "the user did it".
 *
 * CONTRACT:
 *  • runtime-initiated reasons (idle timeout / no-progress watchdog / task
 *    timeout) never claim the user did it, and name the reason
 *  • every other reason — user-stop, smart-merge, user-preempt, autoloop-abort,
 *    a bare `abort()`, unknown, or the legacy _missionKilled flag — keeps the
 *    byte-identical legacy string, because relay suppression, retry guards and
 *    existing pins depend on it
 *  • the block is traceable at WARN with its reason
 */
"use strict";

const logger = require("../logger");

/** Exact strings agent.js aborts with, plus the shared task ceiling. */
const RUNTIME_ABORT_REASONS = new Set([
  "stream_idle_timeout", // src/runtime/sdk/agent.js — stream idle timeout
  "no_progress_watchdog", // src/runtime/sdk/agent.js — onStall
  "no_progress_watchdog_busy", // [#960-d] same watchdog, tripped while a tool was in flight (busy tier)
  "task_timeout", // shared task ceiling
  // [P3-146 2026-11-01] The auto-loop kills its OWN iteration at the 10-minute
  // cap (loop-controller.js `killInFlight("iteration-timeout")` →
  // `yar.abort("autoloop-iteration-timeout")`). That is a runtime give-up, not
  // a human pressing stop — live evidence: mini1 GraceRoy 2026-10-31T21:01:28Z
  // logged `🛑 Abort triggered: autoloop-iteration-timeout` and the 11 rows that
  // followed all read "Task stopped by user." `autoloop-user-abort` stays
  // OUT of this set on purpose: there a human really did stop the loop.
  "autoloop_iteration_timeout",
]);

const LEGACY_USER_ABORT_ERROR = "Task stopped by user.";

function abortReasonText(reason) {
  if (reason === undefined || reason === null) return "";
  if (typeof reason === "string") return reason.trim();
  if (reason instanceof Error) {
    const msg = String(reason.message || reason.name || "").trim();
    // `controller.abort()` with no argument fills `reason` with a synthetic
    // AbortError whose message is not a cause at all (relay.js stop path does
    // exactly that) — it must not be read as one.
    if (/^(this operation was aborted|signal is aborted without reason)/i.test(msg)) return "";
    return msg;
  }
  try {
    return String(reason.message || reason).trim();
  } catch (_) {
    return "";
  }
}

/**
 * @param {*} reason AbortSignal.reason (string, Error, or undefined)
 * @param {boolean} missionKilled legacy relay flag (always user-driven)
 * @returns {{reason:string, userInitiated:boolean, error:string}}
 */
function classifyAbortForGate(reason, missionKilled = false) {
  const text = abortReasonText(reason);
  const key = text.toLowerCase().replace(/[^a-z0-9]+/g, "_");
  if (missionKilled) {
    return { reason: key || "mission_killed", userInitiated: true, error: LEGACY_USER_ABORT_ERROR };
  }
  if (!key) return { reason: "unknown", userInitiated: true, error: LEGACY_USER_ABORT_ERROR };
  if (!RUNTIME_ABORT_REASONS.has(key)) {
    return { reason: key, userInitiated: true, error: LEGACY_USER_ABORT_ERROR };
  }
  return {
    reason: key,
    userInitiated: false,
    error:
      `Task aborted by the runtime (${text}) — the user did not stop this turn. ` +
      `The run was cancelled mid-flight, so retrying this tool now will fail the same way.`,
  };
}

/**
 * Result to return from the master abort gate: logs at WARN (traceable in
 * main.log) and carries the reason next to the message for the failure-log.
 */
function blockedToolResult(reason, missionKilled, toolName, evidence = {}) {
  const verdict = classifyAbortForGate(reason, missionKilled);
  // [P3-241 2026-11-22] ATTRIBUTION. The block used to name a reason with no
  // record of which setter produced it or when, so "reason=user_stop" on a
  // turn nobody stopped was unattributable from main.log. Every block now
  // carries the abort event's source + timestamp (abort-event.js) and whether
  // the signal came from the calling run's own binding or the shared slot.
  let _attr = "";
  try {
    const abortEvent = require("./abort-event");
    const _ev = evidence.signal ? abortEvent.eventFor(evidence.signal) : null;
    const _ageMs = _ev ? Date.now() - _ev.at : null;
    if (_ev) {
      _attr = ` setBy=${_ev.source} setAt=${_ev.at}${_ageMs === null ? "" : ` ageMs=${_ageMs}`} seq=${_ev.seq}`;
    } else if (evidence.slotMeta) {
      _attr = ` setBy=slot@${evidence.slotMeta.seq || 0} setAt=${evidence.slotMeta.at || 0}`;
    } else {
      _attr = " setBy=unrecorded";
    }
    _attr += evidence.ownSignal ? " ownSignal=true" : " ownSignal=false";
  } catch (_) {
    _attr = " setBy=unknown";
  }
  try {
    logger.warn(
      `[ToolExecutor] ABORT GATE: ${toolName} blocked — reason=${verdict.reason}` +
        `${verdict.userInitiated ? " (user-initiated)" : " (runtime-initiated)"}` +
        _attr,
    );
  } catch (e) {
    // [W1110 A92 11:33] The WARN trail is the gate's ONLY traceable record
    // (P3-136 fleet audit: 148 unattributed "Task stopped by user." rows sat
    // unexplained because the source was logged at debug). If the logger
    // itself is down, falling silent here recreates exactly that blind spot —
    // so the block leaves one bounded stderr trail instead. Gate verdict and
    // return shape are unchanged; logging still never blocks the gate.
    console.warn(
      `[ToolExecutor] ABORT GATE: ${toolName} blocked — reason=${verdict.reason}` +
        `${verdict.userInitiated ? " (user-initiated)" : " (runtime-initiated)"}` +
        _attr +
        ` | logger.warn failed: ${String(e && e.message)}`,
    );
  }
  return {
    success: false,
    aborted: true,
    abortReason: verdict.reason,
    error: verdict.error,
  };
}

/**
 * [P3-138 2026-10-31] True when this run's controller is already aborted.
 *
 * From that instant on the master gate blocks EVERY tool call, so another model
 * step cannot do work — it can only produce blocked calls, each one a model
 * round-trip plus a failure-log row. Fleet evidence, 12 h to 2026-10-31T09:00Z:
 * 36 such rows across Eric/Fay/GraceRoy/HugoDay, in clusters of 2–11 (GraceRoy
 * spent 90 s calling 11 tools that could not run). The agent loop asks this so
 * it stops stepping instead of storming a shut gate.
 */
function isRunAborted(controller) {
  const signal = controller ? controller.signal : null;
  return isSignalAborted(signal);
}

/**
 * [P3-146 2026-11-01] True when a bare AbortSignal is already aborted.
 *
 * WHY THE LOOP NEEDS THIS TOO: P3-138 asked only about the run's own
 * controller, but the master abort gate does NOT block on that controller — it
 * blocks on `toolExecutor._abortSignal`, a slot every run overwrites at start
 * (`agent.js` setAbortSignal) and that a concurrent/earlier run can leave
 * aborted. When the two disagree the run is unkillable-but-toolless, which is
 * the exact shape seen live on mini1 GraceRoy 2026-10-31:
 *
 *   21:01:28Z  🛑 Abort triggered: autoloop-iteration-timeout
 *   21:01:31Z→21:02:50Z  11 gate-blocked calls (elapsedMs 0–1) from the SAME
 *            pm-l10n-11lang run, ending with the model asking
 *            `{"command":"echo ok","reason":"Test if tools are responsive"}`
 *   no `[P3-138]` stop line anywhere in main.log — the guard never fired
 *   because that run's own controller was never the aborted one.
 *
 * So the loop asks this about the signal the gate actually consults. A run that
 * cannot execute a single tool must stop stepping whether or not it can name
 * the reason.
 */
function isSignalAborted(signal) {
  return !!(signal && signal.aborted === true);
}

/**
 * [P3-179 2026-11-01] True when a finished step contains a result the master
 * abort gate produced (`aborted: true`).
 *
 * WHY THE LOOP NEEDS EVIDENCE, NOT JUST THE SIGNAL: P3-138/P3-146 ask the
 * signal objects they can reach (`_taskAbort`, `toolExecutor._abortSignal`).
 * Both can name a *healthy* run while the gate itself blocked — live on mini2
 * Fay 2026-11-01, where the gate logged its own WARNs (fay-start.log):
 *   12:47:23Z read_file   blocked reason=smart_merge
 *   12:47:30Z take_screenshot blocked reason=smart_merge
 *   12:47:33Z shell_exec  blocked reason=smart_merge
 *   12:47:36Z a11y_snapshot blocked reason=smart_merge
 *   12:47:40Z perceive    blocked reason=smart_merge
 * and NOT ONE `[P3-138]`/`[P3-146]` stop line was written for that run. The
 * slot the gate consults is a single field on a shared executor, so whichever
 * run wrote it last decides; a run can be gate-blocked while both signals the
 * loop reads look alive.
 *
 * The step's own tool results cannot lie: if the gate blocked, the step says
 * so. From that instant no tool can run, so the next step can only produce
 * more blocked calls — model round-trips and failure-log rows that cannot
 * change the outcome (fleet 2026-11-01 12:30–13:27Z: 26 rows, 5 of them in
 * 17 s, one run asking `echo test-alive` to see whether tools still work).
 */
function stepHitAbortGate(step) {
  try {
    const results = (step && step.toolResults) || [];
    if (!Array.isArray(results)) return false;
    for (const r of results) {
      // AI SDK v6 names the payload `output`; older shapes pass `result`.
      const payload = r && (r.output !== undefined ? r.output : r.result);
      if (isAbortedResult(payload)) return true;
      // `output` may be a wrapped part ({type:'json'|'text', value}).
      if (payload && typeof payload === "object" && isAbortedResult(payload.value)) return true;
    }
  } catch (e) {
    // [W1110 A92 11:33] A malformed step must never break the loop decision —
    // but swallowing it silently also hides WHY the guard returned false, and
    // P3-179's whole premise is that the step's own results are the evidence
    // (Fay 2026-11-01: gate WARNs present, zero stop lines, storm continued).
    // One bounded stderr trail so a corrupt step is diagnosable; return value
    // is unchanged (false — no accidental stop).
    console.warn(`[P3-179] stepHitAbortGate: malformed step ignored (returning false) — ${String(e && e.message)}`);
  }
  return false;
}

function isAbortedResult(value) {
  return !!(value && typeof value === "object" && value.aborted === true);
}

/**
 * [P3-200 2026-11-02] Why a FINISHED TOOL ROUND hit the master abort gate, or
 * null when the round really ran.
 *
 * P3-138 / P3-146 / P3-179 all live in the AI-SDK loop (`agent.js` stopWhen).
 * The Engine — `src/ai/engine.js` `_callProvider` — runs its OWN tool loop: it
 * executes the round, pushes the results back as messages and calls `continue`
 * for the next round, so none of those guards is ever consulted. Live proof on
 * DavidParker (`keep-alive.out`, 4 days, 50 ABORT GATE lines and ZERO
 * P3-138/P3-146/P3-179 lines):
 *   2026-11-02 08:11:57Z  user_preempt abort
 *   08:12:00→08:12:16Z    7 gate-blocked calls, then the model kept stepping
 *   08:12:19Z             anti-stall nudge, another LLM round
 * Bursts like that one are the whole file: 24 user_preempt, 15
 * no_progress_watchdog, 11 user_stop — every one of them a paid round-trip that
 * could not execute, plus a "Task stopped by user." failure row.
 *
 * The Engine records its results as `{ raw, modelSafe }` (engine.js
 * `_executeTool`), and modelSafe is a deep copy of raw, so `aborted` survives
 * either shape.
 *
 * @param {Array} results one round's `_executeTool` returns (or bare results)
 * @returns {{reason:string}|null}
 */
function roundHitAbortGate(results) {
  if (!Array.isArray(results)) return null;
  for (const r of results) {
    const payload = r && r.modelSafe !== undefined ? r.modelSafe : r && r.raw !== undefined ? r.raw : r;
    if (isAbortedResult(payload)) return { reason: String(payload.abortReason || "unknown") };
    // Guard shapes may be wrapped ({type:'json'|'text', value}).
    if (payload && typeof payload === "object" && isAbortedResult(payload.value)) {
      return { reason: String(payload.value.abortReason || "unknown") };
    }
  }
  return null;
}

module.exports = {
  classifyAbortForGate,
  blockedToolResult,
  abortReasonText,
  isRunAborted,
  isSignalAborted,
  isAbortedResult,
  stepHitAbortGate,
  roundHitAbortGate,
  RUNTIME_ABORT_REASONS,
};
