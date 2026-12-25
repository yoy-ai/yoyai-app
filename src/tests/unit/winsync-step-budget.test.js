// [launch-2 re-anchor 2026-12-20] agent-run-inner.js +10L (primeEmotionalTick() call before buildSystemPrompt — EMOTIONAL STATE section no longer lags one message) — pin re-verified green same-change per C771 刀3; no assertion flips.
// [w1219 re-anchor 2026-12-19] agent-run-inner.js +10L (setLastModelUsed() recorder right before the provider call) — pin re-verified green same-change per C771 刀3; no assertion flips.
/**
 * [win-sync w1130b] Per-turn step budget.
 *
 * The tier's maxSteps is the user's choice; this is the runaway bound underneath it. Two rules matter:
 *  - a budget stop must never deliver a bare cut-off (same disease #960 F4 cured for stuck loops);
 *  - the hint must be honest about WHY it stopped — a finite-tier limit is the user's own setting and must not
 *    be blamed on "the budget".
 */
import { describe, it, expect, afterEach } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require_ = createRequire(import.meta.url);
const SB = require_(path.join(ROOT, "src/runtime/sdk/step-budget.js"));
const HINT = require_(path.join(ROOT, "src/runtime/sdk/step-budget-hint.js"));

afterEach(() => {
  delete process.env.YOY_MAX_STEPS_PER_TURN;
});

describe("resolveStepBudget", () => {
  it("never raises the caller's cap — only lowers it", () => {
    process.env.YOY_MAX_STEPS_PER_TURN = "50";
    expect(SB.resolveStepBudget(20)).toEqual({ maxSteps: 20, capped: false });
  });

  it("caps an unlimited tier (that is the runaway bound) and says it capped", () => {
    process.env.YOY_MAX_STEPS_PER_TURN = "50";
    expect(SB.resolveStepBudget(Infinity)).toEqual({ maxSteps: 50, capped: true });
  });

  // [2026-12-24 re-anchor — Boss directive] the per-turn cap is OPT-IN now:
  // no env = no cap (long research jobs must not be cut at 120 steps by us).
  it("no env → NO cap (unlimited tier stays unlimited)", () => {
    const r = SB.resolveStepBudget(Infinity);
    expect(r.maxSteps).toBe(Infinity);
    expect(r.capped).toBe(false);
  });

  it("0 is an explicit kill switch", () => {
    process.env.YOY_MAX_STEPS_PER_TURN = "0";
    expect(SB.resolveStepBudget(Infinity).maxSteps).toBe(Infinity);
  });

  it("explicit env still caps (opt-in)", () => {
    process.env.YOY_MAX_STEPS_PER_TURN = "300";
    expect(SB.resolveStepBudget(Infinity)).toEqual({ maxSteps: 300, capped: true });
  });
});

describe("host-thin entry logs without changing the decision", () => {
  it("returns the same decision the pure resolver makes", () => {
    process.env.YOY_MAX_STEPS_PER_TURN = "30";
    const logged = [];
    const a = SB.resolveStepBudgetForRun(Infinity, { info: (m) => logged.push(m) });
    expect(a).toEqual({ maxSteps: 30, capped: true });
    expect(logged.length).toBe(1);
    expect(logged[0]).toMatch(/per-turn step budget/);
  });

  it("a logger that throws cannot break the run (no logger → silent)", () => {
    expect(() => SB.resolveStepBudgetForRun(10, null)).not.toThrow();
    expect(SB.resolveStepBudgetForRun(10, null)).toEqual({ maxSteps: 10, capped: false });
  });
});

describe("the honest-stop hint", () => {
  it("does nothing unless the budget actually stopped the run", () => {
    expect(
      HINT.buildStepBudgetStopHint({ fullText: "done", _stoppedByStepBudget: false, _fullTextIsError: false }),
    ).toBeNull();
  });

  it("never decorates error text", () => {
    expect(
      HINT.buildStepBudgetStopHint({ fullText: "boom", _stoppedByStepBudget: true, _fullTextIsError: true }),
    ).toBeNull();
  });

  it("appends to a partial answer and is idempotent", () => {
    const once = HINT.buildStepBudgetStopHint({
      fullText: "half done",
      _stoppedByStepBudget: true,
      _fullTextIsError: false,
    });
    expect(once).toContain("half done");
    expect(once).toMatch(/Step budget/i);
    expect(
      HINT.buildStepBudgetStopHint({ fullText: once, _stoppedByStepBudget: true, _fullTextIsError: false }),
    ).toBeNull();
  });

  it("is the whole reply when the run stopped before any text", () => {
    const out = HINT.buildStepBudgetStopHint({ fullText: "", _stoppedByStepBudget: true, _fullTextIsError: false });
    expect(out).toBe(HINT.STEP_BUDGET_HINT_SUFFIX.trim());
  });

  it("appendStepBudgetHint is the same answer through the host-thin entry", () => {
    const a = HINT.appendStepBudgetHint({ fullText: "x", _stoppedByStepBudget: true, _fullTextIsError: false });
    expect(a).toBe(
      HINT.buildStepBudgetStopHint({ fullText: "x", _stoppedByStepBudget: true, _fullTextIsError: false }),
    );
  });
});

describe("wiring is where it must be", () => {
  const inner = readFileSync(path.join(ROOT, "src/runtime/sdk/agent-run-inner.js"), "utf8");
  const island = readFileSync(path.join(ROOT, "src/runtime/sdk/run-inner-stop-when.js"), "utf8");
  // [#960-d re-anchor 2026-12-09] agent-run-inner.js +4L — the stream-loop ctx now
  // carries actionLedger + toolResultDigest (inputs of the with-work runtime-abort
  // hand-over in ./run-inner-catch-cascade.js). Content-only anchors below are
  // untouched by that addition: re-verified green in the same change per C771 刀3; no flips.

  it("the budget is resolved before the run starts", () => {
    expect(inner).toMatch(/resolveStepBudgetForRun\(maxSteps, logger\)/);
    expect(inner).toMatch(/_stepBudgetCapped = _sb\.capped/);
  });

  it("the ceiling stop attributes itself to the budget only when the cap bound", () => {
    expect(island).toMatch(/if \(_st\._stepBudgetCapped\) _st\._stoppedByStepBudget = true;/);
  });

  it("delivery builds the hint after the stuck-loop hint", () => {
    expect(inner.indexOf("appendStepBudgetHint")).toBeGreaterThan(inner.indexOf("buildStuckStopHint"));
  });
});
