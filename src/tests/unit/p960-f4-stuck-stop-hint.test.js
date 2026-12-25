#!/usr/bin/env node
"use strict";
// [#960 F4 2026-11-08] stuck-stop honesty fix — unit tests.
// Covers (a) the pure hint builder ./stuck-stop-hint.js and (b) the stopWhen
// island wiring: nudges exhausted -> _st._stoppedByStuckLoop = true + stop.
// Style: vitest-globals (describe/it/expect injected by setup — no vitest import).
const { buildStuckStopHint, STUCK_STOP_HINT_SUFFIX } = require("../../runtime/sdk/stuck-stop-hint");
const { makeStopWhen } = require("../../runtime/sdk/run-inner-stop-when");

describe("p960-f4 stuck-stop-hint builder", () => {
  it("returns null when the run was NOT stopped by the stuck-loop guard", () => {
    expect(
      buildStuckStopHint({ fullText: "Here is your report.", _stoppedByStuckLoop: false, _fullTextIsError: false }),
    ).toBeNull();
  });

  it("returns null on the error path (error text must not gain a chatty suffix)", () => {
    expect(
      buildStuckStopHint({ fullText: "partial work text", _stoppedByStuckLoop: true, _fullTextIsError: true }),
    ).toBeNull();
  });

  it("appends the suffix to real partial text", () => {
    const out = buildStuckStopHint({
      fullText: "I have opened the file and started editing.",
      _stoppedByStuckLoop: true,
      _fullTextIsError: false,
    });
    expect(out).toBe("I have opened the file and started editing." + STUCK_STOP_HINT_SUFFIX);
  });

  it("makes the hint BE the reply when the stop happened before any text", () => {
    const out = buildStuckStopHint({ fullText: "", _stoppedByStuckLoop: true, _fullTextIsError: false });
    expect(out).toBe(STUCK_STOP_HINT_SUFFIX.trim());
  });

  it("is idempotent: text already carrying the marker is left untouched", () => {
    const marked = "partial text" + STUCK_STOP_HINT_SUFFIX;
    expect(buildStuckStopHint({ fullText: marked, _stoppedByStuckLoop: true, _fullTextIsError: false })).toBeNull();
  });

  it("suffix is bilingual and mentions the 3x repeat + offer to continue", () => {
    expect(STUCK_STOP_HINT_SUFFIX).toMatch(/3 次/);
    expect(STUCK_STOP_HINT_SUFFIX).toMatch(/same operation repeating 3 times/i);
    expect(STUCK_STOP_HINT_SUFFIX).toMatch(/continue|繼續/);
  });
});

describe("p960-f4 stopWhen island wiring", () => {
  const baseCtx = () => ({
    logger: { debug: () => {}, warn: () => {} },
    allMessages: [],
    ERROR_LOOP_THRESHOLD: 3,
    MAX_AUTO_CONTINUE: 3,
    // never triggers: error-spiral must stay out of the way
    checkErrorSpiral: () => ({ message: null, reset: false, abort: false }),
    // always "stuck" for this test — we are testing the nudge-exhausted branch
    detectStuckLoop: () => true,
    _st: {
      maxSteps: 50,
      _consecutiveErrorSteps: 0,
      _taskAbort: null,
      _abortStopLogged: false,
      _autoContinueCount: 0,
      _errorNudgesSent: 0,
      _stuckLoopNudgesSent: 2, // nudges already exhausted
      _stoppedByStuckLoop: false,
    },
  });

  // P3-146 gate-shut guard reads `this.toolExecutor` — the real host invokes
  // stopWhen with the agent as receiver. Bind a benign receiver (toolExecutor
  // null => gate signal null => guard short-circuits, exactly like a healthy
  // un-aborted run).
  const HOST = { toolExecutor: null };
  const mkStep = () => [
    {
      text: "some text longer than twenty characters ...",
      finishReason: "stop",
      toolCalls: [{ toolName: "read_file", input: { p: 1 } }],
    },
  ];

  // [2026-12-24 re-anchor — Boss directive] The run must never self-stop:
  // "唔應該自己斷去除非佢自己個 LM 停低". After 2 nudges the stuck-loop guard
  // now logs once and KEEPS STEPPING (repeat-guard already blocks identical
  // failing calls). _stoppedByStuckLoop stays false; the hint builder stays for
  // legacy history.
  it("keeps stepping after nudges are exhausted (never self-stops the run)", () => {
    const ctx = baseCtx();
    const stop = makeStopWhen.call({}, ctx);
    const decision = stop.call(HOST, { steps: mkStep() });
    expect(decision).toBe(false); // continues — Boss 2026-12-24
    expect(ctx._st._stoppedByStuckLoop).toBe(false);
  });

  it("does NOT raise the flag while nudges remain (nudge branch keeps going, no hint)", () => {
    const ctx = baseCtx();
    ctx._st._stuckLoopNudgesSent = 0;
    const stop = makeStopWhen.call({}, ctx);
    const decision = stop.call(HOST, { steps: mkStep() });
    expect(decision).toBe(false); // nudged, keeps going
    expect(ctx._st._stoppedByStuckLoop).toBe(false); // no hint on the nudge path
    expect(ctx._st._stuckLoopNudgesSent).toBe(1);
  });

  it("a clean non-stuck run never raises the flag", () => {
    const ctx = baseCtx();
    ctx.detectStuckLoop = () => false;
    const stop = makeStopWhen.call({}, ctx);
    const decision = stop.call(HOST, {
      steps: [{ text: "final answer text well past twenty characters", finishReason: "stop", toolCalls: [] }],
    });
    expect(decision).toBe(true); // natural clean stop
    expect(ctx._st._stoppedByStuckLoop).toBe(false);
  });
});
