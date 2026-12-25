"use strict";
/**
 * w-no-self-stop-1224 — [2026-12-24 Boss directive]
 * "唔應該自己斷去除非佢自己個 LM 停低" — a user may run research for hours;
 * the harness must not cut a working run. Removed / relaxed every hard stop
 * that fired while work was progressing:
 *   1. per-turn step budget 120 → OFF unless YOY_MAX_STEPS_PER_TURN is set
 *   2. stuck-loop guard: after 2 nudges it KEEPS STEPPING (was: stop)
 *   3. error-spiral guard: at threshold it ESCALATES (nudge 3) — never aborts
 *   4. stream idle timeout 5 min → 15 min (env YOY_STREAM_IDLE_TIMEOUT_MS)
 *   5. progress watchdog: idle 10 min → 30 min, busy 30 min → 2 h
 *   6. turn hard deadline (pre-stream) 10 min → 20 min
 */
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..", "..", "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const SB = require("../../runtime/sdk/step-budget");
const ESG = require("../../runtime/sdk/error-spiral-guard");

describe("1. step budget is opt-in", () => {
  afterEach(() => delete process.env.YOY_MAX_STEPS_PER_TURN);
  it("no env → unlimited tier stays Infinity (no cap)", () => {
    expect(SB.resolveStepBudget(Infinity)).toEqual({ maxSteps: Infinity, capped: false });
  });
  it("env still caps when explicitly set", () => {
    process.env.YOY_MAX_STEPS_PER_TURN = "500";
    expect(SB.resolveStepBudget(Infinity)).toEqual({ maxSteps: 500, capped: true });
  });
});

describe("2. stuck-loop guard never stops the run", () => {
  it("source: nudges-exhausted branch returns false and does not set _stoppedByStuckLoop", () => {
    const src = read("src/runtime/sdk/run-inner-stop-when.js");
    const i = src.indexOf("Stuck loop persisted after 2 nudges");
    expect(i).toBeGreaterThan(0);
    const block = src.slice(i, i + 700);
    expect(block).toMatch(/return false;/);
    expect(block).not.toMatch(/_st\._stoppedByStuckLoop = true/);
  });
});

describe("3. error-spiral guard escalates instead of aborting", () => {
  it("abort is never true, escalation message is returned", () => {
    const d = ESG.checkErrorSpiral({ _consecutiveErrorSteps: 12, _errorNudgesSent: 2, ERROR_LOOP_THRESHOLD: 8 });
    expect(d.abort).toBe(false);
    expect(d.message && d.message.content).toMatch(/ESCALATION/);
    expect(d.nudgesSent).toBe(3);
  });
  it("does not spam beyond 3 nudges", () => {
    const d = ESG.checkErrorSpiral({ _consecutiveErrorSteps: 12, _errorNudgesSent: 3, ERROR_LOOP_THRESHOLD: 8 });
    expect(d.abort).toBe(false);
    expect(d.message).toBeNull();
  });
});

describe("4. timeouts are long enough for hours-long runs", () => {
  it("stream idle timeout 15 min (env-overridable)", () => {
    const src = read("src/runtime/sdk/stream-timers-consume.js");
    expect(src).toMatch(/YOY_STREAM_IDLE_TIMEOUT_MS\) \|\| 900000/);
  });
  it("progress watchdog: idle 30 min, busy 2 h", () => {
    const src = read("src/runtime/sdk/progress-watchdog.js");
    expect(src).toMatch(/DEFAULT_NO_PROGRESS_MS = 7200000/);
    expect(src).toMatch(/DEFAULT_IDLE_NO_PROGRESS_MS = 1800000/);
  });
  it("turn hard deadline (pre-stream) 20 min", () => {
    const src = read("src/runtime/sdk/turn-deadline-wire.js");
    expect(src).toMatch(/DEFAULT_MS = 20 \* 60 \* 1000/);
  });
});
