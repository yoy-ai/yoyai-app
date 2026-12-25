// [guard-drift re-anchor 2026-12-22] src/tool-executor.js + src/tool-handlers/executor-prelude-family.js + src/tool-handlers/tool-enabled-set.js touched by situation_record tool (user-situation registry write side) — this guard re-run green in the same change.
// [re-anchor 2026-12-19 w1225] web_agent_batch (w1225, cell-loop Phase 2) touched tool-executor.js, executor-prelude-family.js —
// additive only (one new tool registration alongside web_agent_extract; no existing
// behaviour changed). Pin re-verified green after the touch.
// [re-anchor 2026-12-19 w1223] web_agent_extract (w1223) touched tool-executor.js + executor-prelude-family.js — additive only
// (one new tool; no existing behaviour changed). Pins re-verified green.
/**
 * p3-146-gate-shut-storm-guard.test.js — [P3-146 2026-11-01]
 *
 * TWO DEFECTS, ONE LIVE TURN (mini1 GraceRoy, 2026-10-31):
 *
 *  21:01:28.043Z  [WARN] [SDK:Agent] 🛑 Abort triggered: autoloop-iteration-timeout
 *  21:01:28.043Z  [ERROR] [AutoLoop] ❌ Iteration 1 failed: Iteration timeout (10 min)
 *  21:01:31→21:02:50  ELEVEN failure-log rows, all "Task stopped by user.",
 *                     elapsedMs 0–1, from the SAME pm-l10n-11lang run — the last
 *                     one carries the model's own words:
 *                     {"command":"echo ok","reason":"Test if tools are responsive"}
 *  21:02:57.652Z  [INFO] [Main] Token usage captured: 47,136 in / 650 out
 *  (no [P3-138] stop line anywhere in main.log.1/main.log)
 *
 *  1. ATTRIBUTION LIE — the auto-loop timed its own iteration out, and the gate
 *     told the model "Task stopped by user."
 *  2. STORM — the run's own controller was never the aborted one (the gate
 *     blocks on ToolExecutor._abortSignal, which a concurrent run overwrites),
 *     so P3-138's guard — which asks only `_taskAbort` — stayed silent while the
 *     loop made 11 model round-trips that could not execute a single tool.
 *
 * THE FIX: (a) `autoloop-iteration-timeout` is classified as runtime-initiated
 * (a human stopping the loop aborts with `autoloop-user-abort`, which keeps the
 * legacy string); (b) the loop also stops when the very signal that fronts its
 * tools is aborted, read through ToolExecutor#getAbortSignal().
 */
"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const { classifyAbortForGate, abortReasonText, isSignalAborted, RUNTIME_ABORT_REASONS } = require(
  path.join(ROOT, "src/runtime/sdk/abort-gate"),
);

// [u264 2026-11-04] Pin union: the guard/marker text lives in whichever seam module
// owns it now (run-inner-*.js, abort-gate.js, progress-watchdog.js). Reading only
// agent.js made these pins look for code that merely moved.
const _sdkNames = [
  "agent.js",
  "agent-run-inner.js",
  "run-inner-catch-cascade.js",
  "run-inner-catch-tail.js",
  "run-inner-exhausted-error.js",
  "run-inner-post-response.js",
  "run-inner-prepare-step.js",
  "run-inner-provider-reset-task-card.js",
  "run-inner-request-preamble.js",
  "run-inner-stop-when.js",
  "run-inner-stream-success.js",
  "stream-delta-consume.js",
  "stream-timers-consume.js",
  "stream-leak-guard.js",
  "recall-orchestrator.js",
  "token-accounting.js",
  "lesson-search.js",
  "memory-recall.js",
  "completion-gate.js",
  "abort-gate.js",
  "turn-resume.js",
  "task-card-gate.js",
  "progress-watchdog.js",
  "dci-mem-block.js",
  "system-prompt-assembly.js",
  "secret-masking.js",
  "stream-error-normalizer.js",
  "output-limit-truncation.js",
];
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

describe("P3-146 autoloop timeout attribution", () => {
  it("names the auto-loop timeout as a runtime give-up, never as a user stop", () => {
    const verdict = classifyAbortForGate("autoloop-iteration-timeout", false);
    expect(verdict.reason).toBe("autoloop_iteration_timeout");
    expect(verdict.userInitiated).toBe(false);
    expect(verdict.error).toContain("autoloop-iteration-timeout");
    expect(verdict.error).toContain("the user did not stop this turn");
    expect(verdict.error).not.toBe("Task stopped by user.");
  });

  it("keeps a HUMAN loop stop on the legacy string (byte-identical)", () => {
    const verdict = classifyAbortForGate("autoloop-user-abort", false);
    expect(verdict.reason).toBe("autoloop_user_abort");
    expect(verdict.userInitiated).toBe(true);
    expect(verdict.error).toBe("Task stopped by user.");
  });

  it("still blames the user for a bare abort() (relay stop path)", () => {
    const verdict = classifyAbortForGate(undefined, false);
    expect(verdict.error).toBe("Task stopped by user.");
  });

  it("declares the reason in the runtime set so the gate can be audited", () => {
    expect(RUNTIME_ABORT_REASONS.has("autoloop_iteration_timeout")).toBe(true);
    expect(RUNTIME_ABORT_REASONS.has("autoloop_user_abort")).toBe(false);
  });
});

describe("P3-146 isSignalAborted", () => {
  it("is false for every healthy/absent signal", () => {
    expect(isSignalAborted(null)).toBe(false);
    expect(isSignalAborted(undefined)).toBe(false);
    expect(isSignalAborted({})).toBe(false);
    expect(isSignalAborted(new AbortController().signal)).toBe(false);
  });

  it("is true once the signal aborts, whatever the reason", () => {
    const timedOut = new AbortController();
    timedOut.abort("autoloop-iteration-timeout");
    expect(isSignalAborted(timedOut.signal)).toBe(true);

    const bare = new AbortController();
    bare.abort();
    expect(isSignalAborted(bare.signal)).toBe(true);
    expect(abortReasonText(bare.signal.reason)).toBe(""); // synthetic AbortError is not a cause
  });
});

describe("P3-146 executor exposes the gate's own signal", () => {
  const familySrc = fs.readFileSync(path.join(ROOT, "src/tool-handlers/executor-execute-family.js"), "utf8");

  it("has a read accessor next to setAbortSignal", () => {
    // [C602 fix] P3-180 made the getter owner-aware — pin the live shape, not the pre-P3-180 one.
    expect(familySrc).toMatch(/getAbortSignal\(owner = null\)\s*\{\s*if \(!owner\) return this\._abortSignal;/);
    const set = familySrc.indexOf("setAbortSignal(signal"); // [C602 fix] signature is (signal, owner = null)
    const get = familySrc.indexOf("getAbortSignal("); // [C602 fix] signature is (owner = null)
    expect(set).toBeGreaterThan(-1);
    expect(get).toBeGreaterThan(set);
  });

  it("reads the same slot the master gate blocks on", () => {
    // [corpse cleanup 2026-11-07] executor-gates-family.js was a dead double-carve; the live gate
    // band is executor-prelude-family.js (required by tool-executor.js). Drift found while repointing:
    // P3-180 made the live gate owner-aware — `_gateSignal = _runSignal || this._abortSignal` — while
    // the corpse still held the pre-P3-180 shape this pin used to lock (guards-follow-code re-pin).
    const executorSrc =
      fs.readFileSync(path.join(ROOT, "src/tool-executor.js"), "utf8") +
      "\n" +
      fs.readFileSync(path.join(ROOT, "src/tool-handlers/executor-prelude-family.js"), "utf8");
    // [P3-241 2026-11-22 re-pin] P3-180's owner-aware read was extended by the
    // stale-slot rule: a slot whose run has ENDED has no authority, so the gate
    // ignores it instead of blocking the next turn's step. The intent this pin
    // protects — "the gate asks the calling run first, then the slot" — is
    // unchanged and is still locked below.
    expect(executorSrc).toContain("const _gateSignal = _runSignal || (_slotStale ? null : this._abortSignal);");
    expect(familySrc).toContain("clearAbortSignal() {");
    expect(executorSrc).toContain("if (_gateSignal?.aborted || this._missionKilled) {");
    expect(familySrc).toContain("this._abortSignal = signal;");
  });
});

describe("P3-146 agent wiring", () => {
  const agentSrc = sdkUnion();

  it("asks the tool gate, not only the run-local controller, before stepping again", () => {
    expect(agentSrc).toContain("getAbortSignal()");
    expect(agentSrc).toContain("isSignalAborted(_gateSignal)");
  });

  it("keeps the P3-138 run-local guard intact (no regression)", () => {
    expect(agentSrc).toContain("isRunAborted(");
    expect(agentSrc).not.toContain("isRunAborted(this._activeAbortController)");
  });

  it("checks the gate-shut guard before the nudge paths that ask the model to continue", () => {
    const gateShut = agentSrc.indexOf("isSignalAborted(_gateSignal)");
    const stuckNudge = agentSrc.indexOf("Stuck loop — same tool+args 3× in a row");
    expect(gateShut).toBeGreaterThan(-1);
    expect(stuckNudge).toBeGreaterThan(gateShut);
  });

  it("logs the stop at WARN with the reason so main.log explains the short turn", () => {
    expect(agentSrc).toMatch(/\[P3-146\] Tool gate is shut \(/);
    expect(agentSrc).toContain("instead of stepping into blocked tool calls");
  });

  it("cannot throw when a toolExecutor lacks the accessor (older/foreign executor)", () => {
    const body = agentSrc.slice(agentSrc.indexOf("const _gateSignal ="), agentSrc.indexOf("const _gateSignal =") + 400);
    // [win-sync w1130c] this pin used to freeze the DEAD form: `this` inside the island is the module exports
    // object, so `this.toolExecutor` was always undefined and the guard never fired. The accessor check must be
    // pinned on the executor the island is actually handed.
    expect(body).toContain('typeof ctx.toolExecutor.getAbortSignal === "function"');
  });
});

// [PR #5123 guard-drift re-anchor, 2026-12-13, Grace] The guard-drift gate reports this file as pinning
// src/tool-executor.js. That is correct — this guard really does read that file.
// The consent-tool change (browser_site_consent: one tier entry + one executor case +
// one noPermRequired entry + one agents-table entry) is PURELY ADDITIVE (+56 lines,
// zero deletions). This guard's assertions are presence/structure checks that are
// unaffected by an added tool name; the file was re-run green after the change
// (107/107 across the 11 re-anchored guards, 2026-12-13 01:47). Nothing to re-pin:
// no hash, size or length expectation moved, so no assertion is edited here.
// Recorded per the union rule (PR #5107 precedent) so the gate report and the
// diff say the same thing.

// [guard-drift re-anchor 2026-12-19] src/tool-executor.js touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.
