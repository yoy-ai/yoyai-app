// W1115 — run-lifecycle: ONE authority for a turn's state.
// Every invariant here corresponds to a bug that needed its own guard in the last
// 30 days (P3-138/139/143/145/146, #960, #960-b). If these tests pass, those
// guards become redundant and can be deleted.
import { describe, it, expect } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { RunLifecycle, PHASES } = require("../../runtime/sdk/run-lifecycle.js");

const T = 1_700_000_000_000; // fixed clock

describe("W1115 run-lifecycle", () => {
  it("I1: starts idle and walks idle→starting→streaming", () => {
    const r = new RunLifecycle();
    expect(r.phase).toBe(PHASES.IDLE);
    expect(r.start(T)).toBe(true);
    expect(r.phase).toBe(PHASES.STARTING);
    expect(r.streaming(T)).toBe(true);
    expect(r.phase).toBe(PHASES.STREAMING);
  });

  it("I2: abort is idempotent — repeated aborts do not storm", () => {
    const r = new RunLifecycle();
    r.start(T);
    r.streaming(T);
    expect(r.abort("user-stop", T)).toBe(true);
    expect(r.abort("user-stop", T)).toBe(false);
    expect(r.abort("watchdog", T)).toBe(false);
    expect(r.phase).toBe(PHASES.ABORTING);
    expect(r.abortsRequested).toBe(3);
    expect(r.abortsHonoured).toBe(1); // exactly one transition
  });

  it("I3: no beat/progress/step can resurrect a settled run", () => {
    const r = new RunLifecycle();
    r.start(T);
    r.streaming(T);
    r.abort("no_progress", T);
    r.settle("aborted", T);
    expect(r.phase).toBe(PHASES.SETTLED);
    expect(r.beat(T + 1)).toBe(false);
    expect(r.progress(T + 1)).toBe(false);
    expect(r.step(T + 1)).toBe(false);
    expect(r.streaming(T + 1)).toBe(false);
    expect(r.phase).toBe(PHASES.SETTLED);
  });

  it("I4: a failed tool releases its wait exactly once (P3-145)", () => {
    const r = new RunLifecycle();
    r.start(T);
    r.streaming(T);
    const tok = r.enterTool("shell_exec", T);
    expect(r.toolWaitCount()).toBe(1);
    expect(r.phase).toBe(PHASES.TOOL_WAIT);
    expect(r.leaveTool(tok, T + 10, "error")).toBe(true);
    expect(r.toolWaitCount()).toBe(0);
    expect(r.phase).toBe(PHASES.STREAMING);
    expect(r.leaveTool(tok, T + 20, "error")).toBe(false); // idempotent
  });

  it("I4b: parallel tools stay in tool-wait until the LAST one settles", () => {
    const r = new RunLifecycle();
    r.start(T);
    r.streaming(T);
    const a = r.enterTool("read_file", T);
    const b = r.enterTool("web_search", T);
    r.leaveTool(a, T + 5);
    expect(r.phase).toBe(PHASES.TOOL_WAIT);
    expect(r.toolWaitCount()).toBe(1);
    r.leaveTool(b, T + 6);
    expect(r.phase).toBe(PHASES.STREAMING);
  });

  it("I5: settle happens once and records why", () => {
    const r = new RunLifecycle();
    r.start(T);
    r.streaming(T);
    expect(r.settle("completed", T + 100)).toBe(true);
    expect(r.settle("completed", T + 200)).toBe(false);
    expect(r.settleReason).toBe("completed");
  });

  it("I6: evaluate() is a pure function of the clock (stream idle)", () => {
    const r = new RunLifecycle({ limits: { streamIdleMs: 1000 } });
    r.start(T);
    r.streaming(T);
    expect(r.evaluate(T + 500).abort).toBe(false);
    const v = r.evaluate(T + 1500);
    expect(v.abort).toBe(true);
    expect(v.reason).toBe("stream_idle_exceeded");
  });

  it("I6b: a running tool gets the longer tool idle window (P3-143 class)", () => {
    const r = new RunLifecycle({ limits: { streamIdleMs: 1000, toolIdleMs: 10000 } });
    r.start(T);
    r.streaming(T);
    r.enterTool("shell_exec", T);
    expect(r.evaluate(T + 5000).abort).toBe(false); // silent is legitimate
    const v = r.evaluate(T + 20000);
    expect(v.abort).toBe(true);
    expect(v.reason).toBe("tool_idle_exceeded");
  });

  it("I6c: beaten watchdog does not fire (no false abort under steady work)", () => {
    const r = new RunLifecycle({ limits: { streamIdleMs: 1000, noProgressMs: 5000 } });
    r.start(T);
    r.streaming(T);
    for (let i = 1; i <= 5; i++) r.progress(T + i * 500);
    expect(r.evaluate(T + 2600).abort).toBe(false);
  });

  it("wall clock is the hard ceiling", () => {
    const r = new RunLifecycle({ limits: { wallMs: 5000 } });
    r.start(T);
    r.streaming(T);
    r.progress(T + 4000);
    const v = r.evaluate(T + 6000);
    expect(v.abort).toBe(true);
    expect(v.reason).toBe("wall_clock_exceeded");
  });

  it("illegal transitions are refused, never forced silently", () => {
    const r = new RunLifecycle();
    expect(r.streaming(T)).toBe(false); // idle → streaming is illegal
    expect(r.phase).toBe(PHASES.IDLE);
  });

  it("snapshot is self-describing for logs", () => {
    const r = new RunLifecycle({ id: "sched-1" });
    r.start(T);
    r.streaming(T);
    r.enterTool("x", T);
    const s = r.snapshot(T + 10);
    expect(s.id).toBe("sched-1");
    expect(s.phase).toBe(PHASES.TOOL_WAIT);
    expect(s.toolWaits).toBe(1);
    expect(typeof s.idleMs).toBe("number");
  });
});
