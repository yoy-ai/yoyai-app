// step-budget.js — [w1130b] per-turn step budget (WorkBuddy requestMaxStepLimit pattern)
// ─────────────────────────────────────────────────────────────────────────────
// WORKBUDDY LEARN-LIST #2 (research/workbuddy-vs-yoy-deep-comparison.md §J.3).
// Their design, validated in their own code: a REQUEST is bounded by definition
// (requestMaxStepLimit=100, with graceful partial output at the limit), while
// MISSIONS stay unbounded — their maxTurns is per-subagent-task and returns
// "PARTIAL OUTPUT AS COMPLETED" so the parent continues. Boss's directive
// agrees: limits must never cap missions.
//
// YOY today: finite tiers already have the graceful ladder (wrap-up 70%,
// final-delivery 88%, tools-stripped 95%, hard stop) — but the UNLIMITED tier
// is Infinity: a runaway single turn inside it is bounded only by the
// behaviour detectors (rabbit-hole / stagnation / stuck-loop), none of which
// is a hard count. The Jason-class incident lived exactly here.
//
// This module caps EVERY tier at a per-turn budget (default 120) so the
// existing ladder + hard stop engage for unlimited too. The cap only lowers,
// never raises (same rule as the tier ceiling above it). Missions continue
// via AME continuation-driver (auto next turn) or the user saying "continue"
// — the budget-hint tells them so.
//
// Kill-switch: YOY_MAX_STEPS_PER_TURN=0|off|false|no|disabled restores
// Infinity (today's exact behaviour). Any positive integer sets the cap.
// Invalid values fall back to the default (fail-safe, never fail-open).

const DEFAULT_STEP_BUDGET = 120;

/**
 * Read the env cap. Returns null when disabled (DEFAULT), else a positive integer.
 *
 * [2026-12-24 ROOT FIX — Boss directive] The 120-step cap used to apply by
 * DEFAULT to every tier, including the unlimited one. That is OUR OWN hard stop:
 * long research / multi-hour jobs (user: "要等佢行幾個鐘頭") were cut at 120 steps
 * even when the model was making progress, delivered as "I stopped part-way…".
 * Boss: never stop the run ourselves unless the LM stops. So the per-turn cap is
 * now OPT-IN only (explicit YOY_MAX_STEPS_PER_TURN=N); unset = no cap.
 */
function readStepBudgetEnv() {
  const raw = process.env.YOY_MAX_STEPS_PER_TURN;
  if (raw === undefined || raw === null || String(raw).trim() === "") return null;
  const v = String(raw).trim().toLowerCase();
  if (v === "0" || v === "off" || v === "false" || v === "no" || v === "disabled") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 1 || !Number.isInteger(n)) return DEFAULT_STEP_BUDGET;
  return n;
}

/**
 * Apply the per-turn budget to a resolved maxSteps value.
 * Pure: ({maxSteps}) → {maxSteps, capped}.
 *   capped === true ONLY when the env cap actually lowered maxSteps —
 *   that is the signal for the honest budget-stop hint at delivery.
 * @param {number} maxSteps - tier-resolved maxSteps (may be Infinity)
 * @returns {{maxSteps: number, capped: boolean}}
 */
function resolveStepBudget(maxSteps) {
  const cap = readStepBudgetEnv();
  if (cap === null) return { maxSteps, capped: false };
  if (!Number.isFinite(maxSteps)) return { maxSteps: cap, capped: true };
  if (maxSteps > cap) return { maxSteps: cap, capped: true };
  return { maxSteps, capped: false };
}

// [w1130b] Host-thin entry: agent-run-inner is line-ratcheted (r185 G4, <=960), so the logging and the
// attribution flag live here instead of inline.
function resolveStepBudgetForRun(maxSteps, logger) {
  const sb = resolveStepBudget(maxSteps);
  if (sb.maxSteps !== maxSteps && logger && typeof logger.info === "function") {
    logger.info(
      `[SDK:Agent] [w1130b] per-turn step budget: ${maxSteps === Infinity ? "unlimited" : maxSteps} → ${sb.maxSteps} steps (YOY_MAX_STEPS_PER_TURN; missions continue via continuation/「continue」)`,
    );
  }
  return sb;
}

module.exports = { DEFAULT_STEP_BUDGET, readStepBudgetEnv, resolveStepBudget, resolveStepBudgetForRun };
