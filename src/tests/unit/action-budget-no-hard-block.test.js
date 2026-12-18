// action-budget-no-hard-block.test.js — a long autonomous shift must not lose its tools.
//
// WHY (2026-11-23 18:52, Boss: "why do all agents have tool issues"; standing directive: no action caps):
// checkActionBudget shipped a hard block at 1000 tool actions per rolling hour. A legitimate long shift blows through
// that, and then EVERY tool call is refused until the window ages out. Eric was measured at 8153/1000 and reported
// BLOCKED every ten minutes — indistinguishable, from outside, from an agent whose tools are broken.
//
// The warning is the useful part and stays. The block is now opt-in (YOY_ACTION_BUDGET_BLOCK=<n>); runaway loops are
// still bounded by MAX_STEPS and the no-progress watchdog.
//
// RED on parent: the 1001st action is refused by default.

import { describe, it, expect, afterEach } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..", "..");

function fresh() {
  delete require.cache[require.resolve(path.join(ROOT, "src/runtime/action-budget.js"))];
  return require(path.join(ROOT, "src/runtime/action-budget.js")).checkActionBudget;
}

afterEach(() => {
  delete process.env.YOY_ACTION_BUDGET_BLOCK;
});

describe("action budget", () => {
  it("does not block a long run by default (1500 actions)", () => {
    const check = fresh();
    const executor = {};
    let blockedAt = null;
    for (let i = 1; i <= 1500; i++) {
      if (check(executor, "shell_exec")) {
        blockedAt = i;
        break;
      }
    }
    expect(blockedAt).toBeNull();
  });

  it("still honours an explicitly re-armed block", () => {
    process.env.YOY_ACTION_BUDGET_BLOCK = "5";
    const check = fresh();
    const executor = {};
    const results = [];
    for (let i = 1; i <= 7; i++) results.push(check(executor, "shell_exec"));
    // count is incremented BEFORE the comparison, so the block fires ON the Nth action
    expect(results.slice(0, 4).every((r) => r === null)).toBe(true);
    expect(results[4]).toBeTruthy(); // 5th call refused
  });

  it("the refusal text still tells the agent to wrap up", () => {
    process.env.YOY_ACTION_BUDGET_BLOCK = "2";
    const check = fresh();
    const executor = {};
    check(executor, "a");
    check(executor, "b");
    const res = check(executor, "c");
    expect(String(res && res.output)).toMatch(/ACTION BUDGET exceeded/);
  });
});
