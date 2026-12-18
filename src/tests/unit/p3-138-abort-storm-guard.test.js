/**
 * p3-138-abort-storm-guard.test.js — [P3-138 2026-10-31]
 *
 * THE BUG (fleet evidence, 12 h to 2026-10-31T09:00Z):
 *   P3-136 taught the master abort gate to say WHO aborted, which exposed a new
 *   shape: 36 failure-log rows reading "Task aborted by the runtime
 *   (no_progress_watchdog)" spread across Eric (7), Fay (13), GraceRoy (11) and
 *   HugoDay (7). They arrive in clusters of 2–11 blocked calls over up to 90 s
 *   (GraceRoy 07:15:55Z → 07:17:25Z: shell_exec, read_file, yoy_health_check,
 *   list_directory, memory_read, then five more), each with elapsedMs 0–7 —
 *   i.e. the gate refused them instantly.
 *
 *   The run's own signal was aborted, so no tool could ever execute again, yet
 *   the model kept being asked for another step: every step bought a model
 *   round-trip, a blocked tool result, and a failure-log row that could not
 *   change the outcome. The turn burned ~90 s of wall clock after it was
 *   already dead.
 *
 * THE FIX: the agent loop asks abort-gate.isRunAborted() at the top of
 *   stopWhen — an aborted run stops stepping (one WARN naming the reason)
 *   instead of storming a shut gate.
 *
 * WHY IT IS SAFE: the pre-step cascade path (#960 — runtime abort with NO work
 *   done, TTFT stall) throws before any step completes, so stopWhen is never
 *   consulted there; provider failover is unchanged.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const { isRunAborted, abortReasonText } = require(path.join(ROOT, "src/runtime/sdk/abort-gate"));

describe("P3-138 isRunAborted", () => {
  it("is false for a missing controller (never stops a healthy run)", () => {
    expect(isRunAborted(null)).toBe(false);
    expect(isRunAborted(undefined)).toBe(false);
    expect(isRunAborted({})).toBe(false);
    expect(isRunAborted({ signal: null })).toBe(false);
  });

  it("is false while the signal is live", () => {
    const controller = new AbortController();
    expect(isRunAborted(controller)).toBe(false);
  });

  it("is true once the controller aborts — regardless of reason", () => {
    const userStop = new AbortController();
    userStop.abort("user-stop");
    expect(isRunAborted(userStop)).toBe(true);

    const watchdog = new AbortController();
    watchdog.abort("no_progress_watchdog");
    expect(isRunAborted(watchdog)).toBe(true);

    const bare = new AbortController();
    bare.abort(); // relay stop path aborts with no argument
    expect(isRunAborted(bare)).toBe(true);
  });

  it("never throws on a hostile controller (logging must not change the stop decision)", () => {
    // Any object that carries no signal must read as "not aborted" — the guard
    // is consulted on every step, so a throw here would kill healthy runs.
    expect(isRunAborted({ signal: undefined })).toBe(false);
    expect(isRunAborted({ signal: {} })).toBe(false);
    expect(isRunAborted({ signal: { aborted: false } })).toBe(false);
  });

  it("names the runtime reason it stopped for", () => {
    const c = new AbortController();
    c.abort("no_progress_watchdog");
    expect(abortReasonText(c.signal.reason)).toBe("no_progress_watchdog");
  });
});

describe("P3-138 agent-run-inner wiring (u209 split)", () => {
  // [f1470 2026-11-04] RE-PIN, not a loosen. u264 seam-10 moved the stopWhen
  // factory body out of agent-run-inner.js into run-inner-stop-when.js, and the
  // progress watchdog out of agent-run-inner.js into stream-timers-consume.js.
  // The guard's SUBJECT is unchanged (abort consulted at the top of stopWhen,
  // run-local controller, WARN before the nudge); only the file that now owns
  // each line changed. Every assertion below still fails if the behaviour is
  // removed from whichever file holds it.
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
  const agentSrc = read("src/runtime/sdk/agent-run-inner.js");
  const stopWhenSrc = read("src/runtime/sdk/run-inner-stop-when.js");
  const timersSrc = read("src/runtime/sdk/stream-timers-consume.js");

  it("consults the guard inside stopWhen", () => {
    // host wires the factory ...
    expect(agentSrc).toMatch(/stopWhen:\s*_swf\.makeStopWhen\(/);
    // ... and the factory body is where the abort is actually consulted.
    expect(stopWhenSrc).toContain("isRunAborted(_st._taskAbort)");
  });

  // [P3-139 2026-10-31] The first cut of this guard asked the SHARED slot
  // `this._activeAbortController`, which is nulled by scoped-abort.abortRun()
  // right after it aborts (scoped-abort.js:102) and re-nulled at every run start
  // — so isRunAborted() read null and the guard never fired: main.log
  // held zero [P3-138] lines while 106 abort-attributed failure rows piled up. The
  // guard must read the run-local controller, which is the very signal the master
  // gate blocks on.
  it("reads the run-local controller, not the shared slot that abortRun() nulls", () => {
    expect(stopWhenSrc).not.toContain("isRunAborted(this._activeAbortController)");
    // run-local controller reached through the shared state object (_st)
    expect(stopWhenSrc).toContain("isRunAborted(_st._taskAbort)");
    const scopedAbort = read("src/runtime/sdk/scoped-abort.js");
    // The mechanism this test defends: the slot is emptied by the abort itself.
    expect(scopedAbort).toMatch(
      /agent\._activeAbortController\.abort\(_r\);\s*\n\s*agent\._activeAbortController = null;/,
    );
  });

  it("checks the guard before any nudge that asks the model to keep going", () => {
    const guard = stopWhenSrc.indexOf("isRunAborted(_st._taskAbort)");
    const stuckNudge = stopWhenSrc.indexOf("Stuck loop — same tool+args 3× in a row");
    const autoContinue = stopWhenSrc.indexOf("AUTO_CONTINUE");
    expect(guard).toBeGreaterThan(-1);
    expect(stuckNudge).toBeGreaterThan(guard);
    expect(autoContinue).toBeGreaterThan(-1);
  });

  it("logs the stop at WARN so main.log explains a short turn", () => {
    expect(stopWhenSrc).toMatch(/\[P3-138\] Run aborted \(/);
    expect(stopWhenSrc).toContain("instead of stepping into blocked tool calls");
  });

  // [P3-139 2026-10-31] The watchdog aborted with no log line at all, so the 12
  // "no_progress_watchdog" rows on 2026-10-31 could not be correlated with any
  // phase, duration or provider in main.log. One WARN per trip is the fix.
  it("logs the no-progress watchdog trip before aborting", () => {
    const stall = timersSrc.indexOf("onStall: () =>");
    expect(stall).toBeGreaterThan(-1);
    const body = timersSrc.slice(stall, stall + 2600);
    expect(body).toMatch(/No-progress watchdog fired/);
    // [#960-d 2026-12-09] the abort is now tiered (idle → cascade with hand-over,
    // busy → S3 delivery). The invariant is unchanged in spirit: the WARN naming
    // the trip precedes EVERY abort reason the watchdog can raise.
    // Each tier raises its own WARN immediately before its own abort.
    const tiers = [
      ["Stall phase = tool running (busy tier)", "no_progress_watchdog_busy"],
      ["No-progress watchdog fired", "no_progress_watchdog"],
    ];
    for (const [warnText, reason] of tiers) {
      const warnIdx = body.indexOf(warnText);
      const abortIdx = body.indexOf(`_taskAbort.abort("${reason}")`);
      expect(warnIdx).toBeGreaterThan(-1);
      expect(abortIdx).toBeGreaterThan(-1);
      expect(warnIdx).toBeLessThan(abortIdx);
    }
  });
});
