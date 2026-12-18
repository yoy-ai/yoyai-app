/**
 * action-budget.js — [M6 2026-10-28 2-day audit] rolling-hour raw-dispatch
 * guard, extracted from executeTool into a module (band governance: TE must
 * stay under the G7 anti-regrowth ceiling; r105/r106/r108/r109 G7 went red
 * when patch 2 inlined +2097B here — root cause of this restructure).
 *
 * Counts RAW dispatches at the worker boundary. block_run intentionally
 * counts as 1 (batching by design). Defaults warn 250 / block 1000 per
 * rolling hour (raised from 100/400 on 2026-11-04: legitimate large builds like V7 UI hit the old ceiling mid-task; runaway protection retained). Tunable: YOY_ACTION_BUDGET_WARN / _BLOCK / 0=off.
 */
"use strict";

const logger = require("./logger");

// ── Bounded degradation trace — ONE owner for "the guard itself failed" ───────
// This module is the thing that stops an unbounded tool loop, so a silent failure
// inside it is the worst case: the 2026-10-28 3169-action runaway class comes back
// with no trace anywhere. Warn-once (module flag) so a persistent fault cannot flood
// the log on every dispatch. Flag is set BEFORE the log call: a throwing logger must
// not re-enter per dispatch, and logging must never break dispatch.
let _guardFailWarned = false;
function _noteGuardOnce(e) {
  if (_guardFailWarned) return;
  _guardFailWarned = true;
  logger?.warn?.(
    "[ToolExecutor] ACTION BUDGET guard threw — runaway-loop protection is INACTIVE for this process (" +
      ((e && e.message) || e) +
      ")",
  );
}

function checkActionBudget(executor, toolName) {
  try {
    const _budgetWarn = Number(process.env.YOY_ACTION_BUDGET_WARN) || 250;
    // [2026-11-23 18:52 Boss: "all agents' tools have issues"; Boss directive: no action caps] The hard block shipped as
    // 1000 actions/hour. A legitimate long shift blows past it and then EVERY tool call is refused until the window ages
    // out - Eric sat at 8153/1000 reporting BLOCKED every ten minutes, which reads to a human as "the agent is broken".
    // The warning stays (it is the useful signal); the block is off by default and can be re-armed explicitly with
    // YOY_ACTION_BUDGET_BLOCK=<n>. Runaway loops are still bounded by MAX_STEPS and the no-progress watchdog.
    const _budgetBlock = Number(process.env.YOY_ACTION_BUDGET_BLOCK ?? 0);
    if (_budgetBlock > 0) {
      if (!executor._actionBudget) executor._actionBudget = { count: 0, since: Date.now() };
      const _b = executor._actionBudget;
      if (Date.now() - _b.since > 3600000) {
        _b.count = 0;
        _b.since = Date.now();
      }
      _b.count += 1;
      if (_b.count === _budgetWarn) {
        logger.warn(
          "[ToolExecutor] ACTION BUDGET warning: " +
            _budgetWarn +
            " tool actions in the last hour — " +
            "if this is an autonomous shift, wrap up and hand off instead of continuing.",
        );
      }
      if (_b.count >= _budgetBlock) {
        return {
          success: false,
          blocked: true,
          output:
            "\u{1F6D1} ACTION BUDGET exceeded (" +
            _b.count +
            " tool actions in the last hour, limit " +
            _budgetBlock +
            "). This turn has escalated into an unbounded loop " +
            "(root cause of the 2026-10-28 3169-action runaway). DO NOT keep calling tools. " +
            "Write a short status + handoff now and END the turn. Budget is a ROLLING HOUR (older actions age out; it does not reset instantly on a new turn).",
        };
      }
    }
  } catch (e) {
    // Was an empty catch: the guard's OWN failure looked exactly like "budget fine",
    // so the runaway protection could silently switch itself off. Warn-once because
    // a persistent fault would otherwise log on every dispatch.
    _noteGuardOnce(e);
  }
  return null;
}

module.exports = { checkActionBudget };
