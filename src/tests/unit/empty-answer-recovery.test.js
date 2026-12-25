"use strict";

/**
 * empty-answer-recovery.test.js — [root-fix 2026-12-21]
 *
 * Covers the pure decision module for the "model returned no text after tool
 * use" case. Root cause (measured 2026-12-20, main.log.1): ai@6's step loop
 * exits when a step carries no tool calls — stopWhen is never consulted
 * (short-circuit) — so a reasoning-only answer leaves fullText empty and the
 * empty-response guard fires with a false "stuck-loop or MAX_STEPS" diagnosis.
 */

const path = require("path");
const SDK = path.join(__dirname, "..", "..", "runtime", "sdk");
const { EMPTY_ANSWER_RECOVERY_MAX, shouldRecoverEmptyAnswer, recoveryNudge } = require(
  path.join(SDK, "empty-answer-recovery.js"),
);

const BASE = {
  fullText: "",
  toolsUsed: ["shell_exec"],
  streamError: null,
  aborted: false,
  consecutiveErrorSteps: 0,
  errorLoopThreshold: 5,
};

describe("empty-answer-recovery — decision", () => {
  it("recovers the exact case: no text, tools ran, no error, not aborted", () => {
    expect(shouldRecoverEmptyAnswer({ ...BASE })).toBe(true);
  });

  it("is bounded to one re-ask per run", () => {
    expect(EMPTY_ANSWER_RECOVERY_MAX).toBe(1);
  });

  it("does NOT recover when the model produced text", () => {
    expect(shouldRecoverEmptyAnswer({ ...BASE, fullText: "Here is the answer" })).toBe(false);
  });

  it("does NOT recover when whitespace-only text… still empty → recovers", () => {
    expect(shouldRecoverEmptyAnswer({ ...BASE, fullText: "   \n  " })).toBe(true);
  });

  it("does NOT recover when no tool was used (plain empty turn)", () => {
    expect(shouldRecoverEmptyAnswer({ ...BASE, toolsUsed: [] })).toBe(false);
  });

  it("does NOT recover when the stream errored", () => {
    expect(shouldRecoverEmptyAnswer({ ...BASE, streamError: new Error("boom") })).toBe(false);
  });

  it("does NOT recover when the run was aborted", () => {
    expect(shouldRecoverEmptyAnswer({ ...BASE, aborted: true })).toBe(false);
  });

  it("does NOT recover when the error-loop threshold was reached", () => {
    expect(shouldRecoverEmptyAnswer({ ...BASE, consecutiveErrorSteps: 5, errorLoopThreshold: 5 })).toBe(false);
  });

  it("recovers below the error-loop threshold", () => {
    expect(shouldRecoverEmptyAnswer({ ...BASE, consecutiveErrorSteps: 4, errorLoopThreshold: 5 })).toBe(true);
  });

  it("treats a non-finite threshold as no threshold (Infinity)", () => {
    expect(shouldRecoverEmptyAnswer({ ...BASE, consecutiveErrorSteps: 99, errorLoopThreshold: undefined })).toBe(true);
  });
});

describe("empty-answer-recovery — nudge", () => {
  it("returns a non-empty system nudge that asks for the answer as text", () => {
    const t = recoveryNudge();
    expect(typeof t).toBe("string");
    expect(t.length).toBeGreaterThan(40);
    expect(t).toMatch(/empty/i);
    expect(t).toMatch(/text/i);
  });
});

describe("empty-answer-recovery — wiring (source contract)", () => {
  const fs = require("fs");
  const src = fs.readFileSync(path.join(SDK, "run-inner-stream-success.js"), "utf8");

  it("stream-success calls the recovery module and re-asks via consumeStreamWithTimers", () => {
    expect(src).toContain('require("./empty-answer-recovery")');
    expect(src).toContain("shouldRecoverEmptyAnswer({");
    expect(src).toContain("recoveryNudge()");
    expect(src).toContain("_stream = await consumeStreamWithTimers(_consumeArgs);");
  });

  it("the guard message no longer claims stuck-loop/MAX_STEPS for every case", () => {
    const guard = fs.readFileSync(path.join(SDK, "empty-response-guard.js"), "utf8");
    expect(guard).not.toContain("empty response after tool use — stuck-loop or MAX_STEPS hit");
    expect(guard).toContain("the model returned no text");
  });
});
