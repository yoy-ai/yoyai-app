"use strict";
const { toolCallArgs } = require("./stuck-loop-detector");
/**
 * sleep-loop-detector.js — SLEEP-LOOP DETECTION
 *
 * Extracted verbatim from src/runtime/sdk/agent.js L1287-1308 (AME C360).
 * No behaviour change: same 6-step window, same /\bsleep\s+\d/ regex, same
 * threshold (>=3 sleeps AND stepNumber > 5), same console.warn text, same
 * nudge text, same order.
 *
 * WHY THIS EXISTS (original comments preserved inline below):
 * Repeated shell_exec calls with "sleep N && check" in the args are always
 * wasteful — one longer wait beats many short ones.
 *
 * CONTRACT: ({ steps, stepNumber }) -> { sleepCount, log, nudge } | null.
 * PURE: zero `this`, zero await, no closure mutation, does not log, does not
 * call _tailNudge. The CALLER owns console.warn + _tailNudge + the early
 * return, so the enclosing prepareStep early-return semantics are untouched.
 */

function detectSleepLoopNudge({ steps, stepNumber }) {
  // ── Sleep-loop detection — the REAL problem pattern ───────
  // Detect: repeated shell_exec with "sleep" in the command args.
  // This is always wasteful — use one longer wait, not repeated short ones.
  {
    const recentCmds = steps.slice(-6).flatMap((s) =>
      (s.toolCalls || [])
        .filter((tc) => tc.toolName === "shell_exec")
        .map((tc) => {
          const inp = toolCallArgs(tc) ?? {};
          return typeof inp.command === "string" ? inp.command : "";
        }),
    );
    const sleepCount = recentCmds.filter((c) => /\bsleep\s+\d/.test(c)).length;
    if (sleepCount >= 3 && stepNumber > 5) {
      return {
        sleepCount,
        log: `[SDK:Agent] 😴 Sleep-loop detected — ${sleepCount} sleep commands in last 6 steps`,
        nudge:
          `\n\n[🚨 CRITICAL: You are running repeated "sleep N && check" commands — this wastes massive time and tokens.\n` +
          `STOP sleeping. The result you're waiting for has either completed or failed.\n` +
          `Check the current state ONCE, then summarize what you found and respond to the user immediately.]`,
      };
    }
  }
  return null;
}

module.exports = { detectSleepLoopNudge };
