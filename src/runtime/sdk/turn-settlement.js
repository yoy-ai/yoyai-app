"use strict";
// [AME C392] Turn entry: entitlement gate + auto-refund settlement.
// Extracted VERBATIM from SDKAgent#run() (agent.js L330-401 @ ec91fe5f) — zero
// behaviour change. One user instruction = one billable Deep Task (Bible v2.0 §4).
// Fail-open: settlement must never break (or mask) a turn. Nested cascade retries
// return early and reuse the enclosing turn's task instead of re-keying it.

// [LaneB 2026-11-09 §5] W-signal: task-tracker start failures must be visible.
// Counter (audit COUNTER_NAME_RE) + warn-once (ops). Fail-open unchanged: the
// turn still runs untracked — we only stop the swallow from being silent.
const taskStartFailures = { count: 0 };
let _taskStartWarned = false;

// [W1110 2026-11-10] MONEY-PATH VISIBILITY. Both requires below are fail-open
// by design (settlement must never break or mask a turn), but a silent failure
// meant the user's Deep Task could be consumed with ZERO trail anywhere: the
// main process is the only thing that knows the turn died, so if auto-refund
// cannot even be loaded, nothing ever settles the bill. Counter + warn-once
// (per process per source) because settleTurn runs on EVERY top-level turn.
const settleDepFailures = { count: 0 };
const _settleDepsWarned = new Set();
function _warnSettleDepOnce(source, err) {
  settleDepFailures.count += 1;
  if (_settleDepsWarned.has(source)) return;
  _settleDepsWarned.add(source);
  const detail = (err && (err.code || err.message)) || String(err);
  console.warn(
    `[turn-settlement] ${source} unavailable (${detail}) — failing open: this turn's settlement/tracking is skipped. expected: stripped build or missing module`,
  );
}

// [beat1130 cc37] Single-owner band helpers; bodies are BYTE-VERBATIM lines from
// the pre-refactor settleTurn (debt queue complexity CC37->30), original indent
// kept (same function-body level). Sequencer order is load-bearing: deps ->
// breaker gate -> clear-on-success wrapper -> dispatch.
function _loadSettleDeps() {
  let taskTracker = null;
  try {
    taskTracker = require("../../task-state").tracker;
  } catch (e) {
    _warnSettleDepOnce("task-state tracker", e);
  }
  // W119 — Bible §4: "YOY's own error → auto-refund 1."
  // Until now only the RENDERER could request a refund, so a crashed turn
  // silently ate 1 of the user's 5 daily Deep Tasks. The main process —
  // which is the thing that knows the turn died — never settled the bill.
  // Fail-open: settlement must never break (or mask) a turn.
  let autoRefund = null;
  try {
    autoRefund = require("../../account/deep-task-auto-refund.js");
  } catch (e) {
    _warnSettleDepOnce("deep-task-auto-refund", e);
  }
  return { taskTracker, autoRefund };
}

async function _settleTurnCore({ agent, opts, logger }) {
  const { taskTracker, autoRefund } = _loadSettleDeps();
  // [W1217 2026-12-17] repeat-task-breaker REMOVED (Boss directive 2026-12-17).
  // It fingerprinted the USER's message text, so a legitimate retry
  // ("please continue" x5 after consecutive turn crashes) tripped it and
  // refused the turn before any provider call. Cross-turn repetition of a
  // short directive is not a stall signal; the no-progress watchdog owns
  // stall detection. Incident: 2026-12-17 21:02 (fp 879e847352d11015).
  const _clearIfClean = (r) => r; // identity — no breaker record left to clear

  // Nested call (cascade retry) inherits the enclosing turn's async
  // context — reuse that task, do not re-key it.
  if (taskTracker && taskTracker.currentTurnId()) {
    return _clearIfClean(await agent._runInner(opts));
  }
  // ── Entitlements: one user instruction = one billable Deep Task ────────
  // Launch Bible v2.0 §4. Nested/cascade runs returned above, so this only
  // fires for a real top-level user turn. The gate treats repeat calls with
  // the same key inside the follow-up window as the same task (free).
  // Fail-open: entitlement must never break a turn.
  let _entTaskKey = null;
  try {
    if (agent.toolExecutor && typeof agent.toolExecutor.beginUserTurn === "function") {
      _entTaskKey = agent.toolExecutor.beginUserTurn(
        `turn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      );
    }
  } catch (e) {
    // Fail-open, but never silent: a broken gate must be visible in the log.
    logger.debug(`[Entitlement] beginUserTurn skipped: ${e.message}`);
  }
  let _turnTaskId = null;
  if (taskTracker) {
    try {
      _turnTaskId = `turn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const _req = typeof opts.text === "string" && opts.text.trim() ? opts.text.trim().slice(0, 200) : null;
      taskTracker.start(_turnTaskId, _req);
    } catch (_) {
      taskStartFailures.count++; // [LaneB §5] counter — swallow made audit-visible
      if (!_taskStartWarned) {
        _taskStartWarned = true;
        console.warn(`[TurnSettlement] task tracking failed — turn continues untracked: ${_ && _.message}`);
      }
      _turnTaskId = null; // tracking failed → still run the turn (fail-open pinned)
    }
  }
  if (!_turnTaskId) {
    if (!autoRefund || typeof autoRefund.withAutoRefund !== "function") {
      return _clearIfClean(await agent._runInner(opts));
    }
    return _clearIfClean(
      await autoRefund.withAutoRefund(agent.toolExecutor, () => agent._runInner(opts), {
        taskKey: _entTaskKey,
      }),
    );
  }
  try {
    if (autoRefund && typeof autoRefund.withAutoRefund === "function") {
      return _clearIfClean(
        await autoRefund.withAutoRefund(
          agent.toolExecutor,
          () => taskTracker.runTurn(_turnTaskId, () => agent._runInner(opts)),
          { taskKey: _entTaskKey },
        ),
      );
    }
    return _clearIfClean(await taskTracker.runTurn(_turnTaskId, () => agent._runInner(opts)));
  } finally {
    try {
      taskTracker.complete(_turnTaskId);
    } catch (_) {
      /* best-effort */
    }
  }
}

/**
 * [P3-241 2026-11-22] A finished top-level turn must stop owning the shared
 * abort slot. `toolExecutor._abortSignal` is written once per run start and was
 * never cleared, so an aborted turn left a permanently-aborted signal readable
 * by whatever ran next — which is how a turn that had already reported its
 * tokens still blocked a following step with reason=user_stop.
 *
 * Nested/cascade runs share the enclosing turn's slot and must NOT clear it, so
 * this wrapper asks whether a turn was already in flight before delegating.
 */
async function settleTurn(args) {
  const { agent } = args || {};
  let _nested = false;
  try {
    const { taskTracker } = _loadSettleDeps();
    _nested = !!(taskTracker && taskTracker.currentTurnId());
  } catch (_) {
    _nested = false; // unknown → treat as top-level (clearing a dead slot is safe)
  }
  try {
    return await _settleTurnCore(args);
  } finally {
    if (!_nested) {
      try {
        const te = agent && agent.toolExecutor;
        if (te && typeof te.clearAbortSignal === "function") te.clearAbortSignal();
      } catch (e) {
        // Fail-open, never silent: a slot that cannot be cleared is the very
        // condition P3-241 fixes, so it must be visible at debug.
        const _lg = args && args.logger;
        if (_lg && typeof _lg.debug === "function") {
          _lg.debug(`[P3-241] clearAbortSignal skipped: ${e && e.message ? e.message : e}`);
        }
      }
    }
  }
}

module.exports = { settleTurn };
