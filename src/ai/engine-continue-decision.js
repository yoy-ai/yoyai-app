/**
 * [2026-12-05 Boss directive] "無論用咩 model 都應該一路 continue 幫 user 去做，唔應該無啦啦卡住。"
 *
 * A turn that ends on a lead-in ("…RED-first 落手：") is unfinished, and the agent going quiet there is the
 * "stuck mid-task" symptom seen across models. The SDK path has detectDanglingLeadIn + a completion gate; the ENGINE
 * path (which serves chat) had neither, and its anti-stall nudge was gated to `provider === "openai"`.
 *
 * This module is the one decision both engine rounds consult. It is pure so it can be pinned:
 *   - continue only when the reply looks UNFINISHED (dangling lead-in), or when the run already used tools and the
 *     model did not declare the task complete;
 *   - never nudge a plain answer (no tools this run, no lead-in) — ordinary Q&A must stay ordinary;
 *   - bounded by `max` so a chatty model cannot loop forever.
 */
"use strict";

const { detectDanglingLeadIn } = require("../runtime/sdk/dangling-lead-in");

const MAX_CONTINUES_DEFAULT = 3;

// A model that says it is done gets to be done. Anything else is treated as mid-task.
/* eslint-disable security/detect-unsafe-regex -- measured linear: 0.2 ms @ 80,000 spaces after TASK,
   0.9 ms @ 80,000 spaces after "all" (doubling probe, 2026-12-09); flat literal alternation, single-level
   quantifiers. Block form on purpose: a next-line directive strands when biome wraps the declaration. */
const _COMPLETE_RE =
  /(?:TASK\s*COMPLETE|任務完成|任务完成|全部完成|已完成全部|all\s+(?:tasks?|work)\s+(?:is\s+)?(?:done|complete)|nothing\s+left\s+to\s+do)/i;
// eslint-enable security/detect-unsafe-regex

const CONTINUE_NUDGE_TEXT =
  "Continue exactly where you left off and finish the work. Do not restate what you have already done, " +
  "do not ask for permission, and do not stop mid-sentence. When the task is genuinely finished, reply with " +
  "TASK COMPLETE and a one-line summary.";

/**
 * @param {{reply:string, provider:string, usedTools:boolean, continueCount:number, max?:number}} p
 * @returns {{action:"continue"|"stop", reason:string, nudge?:string, count?:number}}
 */
function planEngineContinue({ reply, provider: _provider, usedTools, continueCount, max }) {
  const text = String(reply || "");
  const limit = Number.isFinite(max) ? max : MAX_CONTINUES_DEFAULT;
  const used = Number.isFinite(continueCount) ? continueCount : 0;
  if (!text.trim()) return { action: "stop", reason: "empty" };
  if (used >= limit) return { action: "stop", reason: "budget-exhausted" };

  // 1) Unfinished sentence — the exact Eric shape, and it applies to EVERY provider.
  if (detectDanglingLeadIn(text)) {
    return { action: "continue", reason: "dangling-lead-in", nudge: CONTINUE_NUDGE_TEXT, count: used + 1 };
  }

  // 2) Mid-task narration: tools ran earlier in this run, the model did not declare completion, and the reply is
  // SHORT. The length bound matters: a long final report after tools is an answer, not a stall, and nudging it would
  // burn up to three extra model rounds on every agent turn.
  if (usedTools === true && !_COMPLETE_RE.test(text) && text.trim().length < 160) {
    return { action: "continue", reason: "unfinished-after-tools", nudge: CONTINUE_NUDGE_TEXT, count: used + 1 };
  }

  return { action: "stop", reason: "finished-or-untouched" };
}

module.exports = { planEngineContinue, CONTINUE_NUDGE_TEXT, MAX_CONTINUES_DEFAULT, _COMPLETE_RE };
