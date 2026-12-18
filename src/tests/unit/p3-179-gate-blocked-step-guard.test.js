/**
 * p3-179-gate-blocked-step-guard.test.js — [P3-179 2026-11-01]
 *
 * THE DEFECT THE SIGNAL GUARDS COULD NOT SEE (mini2 Fay, 2026-11-01):
 *
 *  12:47:22.750Z  [WARN] [SDK:Agent] 🛑 Scoped abort (home): smart-merge
 *  12:47:23Z  ABORT GATE: read_file blocked — reason=smart_merge
 *  12:47:30Z  ABORT GATE: take_screenshot blocked — reason=smart_merge
 *  12:47:33Z  ABORT GATE: shell_exec blocked — reason=smart_merge
 *  12:47:36Z  ABORT GATE: a11y_snapshot blocked — reason=smart_merge
 *  12:47:40Z  ABORT GATE: perceive blocked — reason=smart_merge
 *  (those WARNs are in fay-start.log; main.log carried the same five calls as
 *   failure-log rows "Task stopped by user.", elapsedMs 0–1)
 *  ZERO [P3-138] / [P3-146] stop lines for that run.
 *
 * P3-138 asks `_taskAbort` and P3-146 asks `toolExecutor.getAbortSignal()`. Both
 * read signal OBJECTS, and the gate consults a single shared slot on the
 * executor, so a run can be gate-blocked while the objects the loop reads name
 * a healthy run. The gate's own answer — `aborted: true` on the result — is the
 * one piece of evidence that cannot disagree, because it IS the block.
 *
 * THE FIX: once a finished step contains a gate-blocked result, the loop stops.
 * From that instant no tool can run, so another step can only make model
 * round-trips and failure-log rows that cannot change the outcome.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const { stepHitAbortGate } = require(path.join(ROOT, "src/runtime/sdk/abort-gate"));

// [u264 2026-11-04] Pin union: the guard/marker text lives in whichever seam module
// owns it now (run-inner-*.js, abort-gate.js, progress-watchdog.js). Reading only
// agent.js made these pins look for code that merely moved.
const _sdkNames = ["agent.js","agent-run-inner.js","run-inner-catch-cascade.js","run-inner-catch-tail.js","run-inner-exhausted-error.js","run-inner-post-response.js","run-inner-prepare-step.js","run-inner-provider-reset-task-card.js","run-inner-request-preamble.js","run-inner-stop-when.js","run-inner-stream-success.js","stream-delta-consume.js","stream-timers-consume.js","stream-leak-guard.js","recall-orchestrator.js","token-accounting.js","lesson-search.js","memory-recall.js","completion-gate.js","abort-gate.js","turn-resume.js","task-card-gate.js","progress-watchdog.js","dci-mem-block.js","system-prompt-assembly.js","secret-masking.js","stream-error-normalizer.js","output-limit-truncation.js"];
const _sdkRead = require("node:fs").readFileSync;
const sdkUnion = () =>
  _sdkNames
    .map((n) => {
      try {
        return _sdkRead(require("node:path").join(__dirname, "../../runtime/sdk", n), "utf8");
      } catch {
        return "";
      }
    })
    .join("\n");

describe("P3-179 stepHitAbortGate — reads the block off the step", () => {
  it("is true for an AI SDK v6 step whose output is a gate block", () => {
    const step = { toolResults: [{ toolName: "read_file", output: { success: false, aborted: true } }] };
    expect(stepHitAbortGate(step)).toBe(true);
  });

  it("is true for the legacy `result` shape", () => {
    const step = { toolResults: [{ toolName: "shell_exec", result: { success: false, aborted: true } }] };
    expect(stepHitAbortGate(step)).toBe(true);
  });

  it("is true when the block sits inside a wrapped output part", () => {
    const step = { toolResults: [{ output: { type: "json", value: { aborted: true } } }] };
    expect(stepHitAbortGate(step)).toBe(true);
  });

  it("is true when only ONE result of the step was blocked", () => {
    const step = {
      toolResults: [{ output: { success: true } }, { output: { success: false, aborted: true } }],
    };
    expect(stepHitAbortGate(step)).toBe(true);
  });

  it("is false for healthy, empty, and malformed steps (no accidental stop)", () => {
    expect(stepHitAbortGate(null)).toBe(false);
    expect(stepHitAbortGate(undefined)).toBe(false);
    expect(stepHitAbortGate({})).toBe(false);
    expect(stepHitAbortGate({ toolResults: [] })).toBe(false);
    expect(stepHitAbortGate({ toolResults: "nope" })).toBe(false);
    expect(stepHitAbortGate({ toolResults: [null, {}, { output: null }] })).toBe(false);
  });

  it("is false for an ordinary tool failure — only the gate's own verdict counts", () => {
    const step = { toolResults: [{ output: { success: false, error: "ENOENT: no such file" } }] };
    expect(stepHitAbortGate(step)).toBe(false);
  });

  it("is false when aborted is merely truthy-but-not-true", () => {
    const step = { toolResults: [{ output: { aborted: "yes" } }] };
    expect(stepHitAbortGate(step)).toBe(false);
  });
});

describe("P3-179 agent wiring", () => {
  // [C602 fix] #992 revived the u209 split - the run body lives in agent-run-inner.js
  const agentSrc = sdkUnion();

  it("asks the gate-blocked step question before stepping again", () => {
    expect(agentSrc).toContain("stepHitAbortGate(steps[steps.length - 1])");
  });

  it("keeps both earlier guards intact (P3-138, P3-146)", () => {
    expect(agentSrc).toContain("isRunAborted(");
    expect(agentSrc).toContain("isSignalAborted(_gateSignal)");
  });

  it("sits AFTER the signal guards and BEFORE the nudge paths that ask the model to continue", () => {
    const p146 = agentSrc.indexOf("isSignalAborted(_gateSignal)");
    const p179 = agentSrc.indexOf("stepHitAbortGate(steps[steps.length - 1])");
    const stuckNudge = agentSrc.indexOf("Stuck loop — same tool+args 3× in a row");
    expect(p146).toBeGreaterThan(-1);
    expect(p179).toBeGreaterThan(p146);
    expect(stuckNudge).toBeGreaterThan(p179);
  });

  it("logs the stop once at WARN so the short turn is explicable after the fact", () => {
    expect(agentSrc).toMatch(/\[P3-179\] Step \$\{steps\.length\} came back from the abort gate/);
    expect(agentSrc).toContain("instead of stepping into more blocked tool calls");
  });
});
