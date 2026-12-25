// [launch-2 re-anchor 2026-12-20] agent-run-inner.js +10L (primeEmotionalTick() call before buildSystemPrompt — EMOTIONAL STATE section no longer lags one message) — pin re-verified green same-change per C771 刀3; no assertion flips.
// [w1219 re-anchor 2026-12-19] agent-run-inner.js +10L (setLastModelUsed() recorder right before the provider call) — pin re-verified green same-change per C771 刀3; no assertion flips.
/**
 * [win-sync w1130c] P3-146 (gate-shut guard) had been silently dead since the seam-10 extraction: the island was
 * moved to module scope, so `this.toolExecutor` read undefined and the guard could never fire. A dead safety guard
 * is worse than none — it reads as protection in code review.
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require_ = createRequire(import.meta.url);
const { makeStopWhen } = require_(path.join(ROOT, "src/runtime/sdk/run-inner-stop-when.js"));

const SRC = readFileSync(path.join(ROOT, "src/runtime/sdk/run-inner-stop-when.js"), "utf8");
const HOST = readFileSync(path.join(ROOT, "src/runtime/sdk/agent-run-inner.js"), "utf8");
// [#960-d re-anchor 2026-12-09] agent-run-inner.js +4L — the stream-loop ctx now
// carries actionLedger + toolResultDigest (inputs of the with-work runtime-abort
// hand-over in ./run-inner-catch-cascade.js). Content-only anchors below are
// untouched by that addition: re-verified green in the same change per C771 刀3; no flips.

function build(executor) {
  return makeStopWhen({
    logger: { debug() {}, info() {}, warn() {}, error() {} },
    allMessages: [],
    ERROR_LOOP_THRESHOLD: 99,
    MAX_AUTO_CONTINUE: 99,
    checkErrorSpiral: () => false,
    detectStuckLoop: () => false,
    toolExecutor: executor,
    _st: {
      maxSteps: 99,
      _stepBudgetCapped: false,
      _stoppedByStepBudget: false,
      _stoppedByStuckLoop: false,
      _consecutiveErrorSteps: 0,
      _taskAbort: null,
      _autoContinueCount: 0,
      _abortStopLogged: false,
    },
  });
}

describe("the guard reaches the executor that was passed in", () => {
  it("calls getAbortSignal on the ctx executor (proof the read is live)", () => {
    let calls = 0;
    const fn = build({
      getAbortSignal() {
        calls += 1;
        return null;
      },
    });
    return Promise.resolve(fn({ steps: [] })).then(() => {
      expect(calls).toBeGreaterThan(0);
    });
  });

  it("does not throw when the executor is absent or foreign", () => {
    const fn = build(undefined);
    return Promise.resolve(fn({ steps: [] })).then((r) => expect(typeof r).toBe("boolean"));
  });
});

describe("the source no longer reads `this` for the executor", () => {
  it("uses the ctx variable", () => {
    expect(SRC).toMatch(/ctx\.toolExecutor && typeof ctx\.toolExecutor\.getAbortSignal === "function"/);
    expect(SRC).not.toMatch(/this\.toolExecutor &&/);
  });

  it("the host passes the stable reference", () => {
    expect(HOST).toMatch(/toolExecutor: this\.toolExecutor,/);
  });
});
