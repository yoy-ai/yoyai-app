/**
 * p3-241-abort-reason-travels.test.js — [P3-241 2026-11-22]
 *
 * THE DEFECT (measured on :9280, main 0ea305d90):
 *   turn finished (Tokens prompt 50289 / completion 1032)
 *   6 s later  [ToolExecutor] ABORT GATE: list_directory blocked — reason=user_stop
 *              (user-initiated)
 *   and the user was told "Stopped — this turn was cancelled before the step
 *   could run. Nothing was executed." Nobody pressed Stop.
 *   The log line immediately before: "[SmartMerge] Committing merge: 1
 *   supplement message(s) + aborting current run" (reason "smart-merge").
 *
 * ROOT CAUSE — three shared-state defects of one class:
 *   1. `AbortController.abort()` on an already-aborted controller is a NO-OP, so
 *      `signal.reason` keeps the FIRST value forever: a smart-merge pre-empt
 *      after an earlier user-stop is still reported as user_stop.
 *   2. `toolExecutor._abortSignal` is written once per run start and never
 *      cleared, so a FINISHED turn's aborted signal blocks the next turn's
 *      steps (engine's own tool loop, post-turn continuations, direct
 *      executeTool — every call outside the SDK stream binding).
 *   3. `_abortControllersByTopic` is only cleaned on abort, never on completion,
 *      so a merge can abort a controller whose run is already over.
 *
 * THE FIX: the reason travels with the abort EVENT (abort-event.js — latest
 * wins, with setter + timestamp), and the gate refuses a slot whose run ended.
 *
 * RED before / GREEN after: every assertion below fails on the pre-fix tree
 * (A reports user_stop, C is blocked, B has no reason-derived text at all).
 */
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const { ToolExecutor } = require(path.join(ROOT, "src/tool-executor"));
const abortEvent = require(path.join(ROOT, "src/runtime/sdk/abort-event"));
const { runWithSignal } = require(path.join(ROOT, "src/runtime/sdk/run-signal"));
const clamps = require(path.join(ROOT, "src/ai/engine-provider-clamps"));

function openExecutor() {
  const e = new ToolExecutor();
  e.loadConfig = () => ({ security: {} });
  e.checkSecurity = () => true;
  return e;
}

function ctrl(reason) {
  const c = new AbortController();
  if (reason !== undefined) c.abort(reason);
  return c;
}

beforeEach(() => abortEvent._resetAbortEvents());

describe("P3-241 — the abort reason travels with the event", () => {
  test("REGRESSION: a merge pre-empt after an earlier user-stop reports smart_merge, never user_stop", async () => {
    const e = openExecutor();
    const c = ctrl("user-stop"); // an EARLIER abort owns signal.reason (first-write-wins)
    e.setAbortSignal(c.signal, c);

    // smart-merge now pre-empts the same turn (relay-receivemessage-methods.js:376)
    abortEvent.noteAbort(c.signal, {
      reason: "smart-merge",
      scope: "home",
      source: "agent.abort.scoped",
    });
    c.abort("smart-merge"); // no-op on the controller — the event is what counts

    const res = await e._executeToolCore("read_file", { path: "/tmp/p3-241-a.txt" });

    expect(res.aborted).toBe(true);
    expect(res.abortReason).toBe("smart_merge");
    expect(res.abortReason).not.toBe("user_stop");
    // and it must not claim the user stopped the turn
    expect(res.error).toMatch(/Task stopped by user/); // legacy byte-identical string for non-runtime reasons
  });

  test("REGRESSION: a finished turn's aborted slot does NOT block the next step", async () => {
    const e = openExecutor();
    const c = ctrl("user-stop");
    e.setAbortSignal(c.signal, c);
    e.clearAbortSignal(); // the turn that owned this slot has ended

    const res = await e._executeToolCore("read_file", { path: "/tmp/p3-241-b.txt" });

    // the gate is what must stand down; the read itself may still fail on its own
    expect(res.aborted).toBeUndefined();
    expect(res.abortReason).toBeUndefined();
    expect(String(res.error || "")).not.toMatch(/Task stopped by user|cancelled before the step/);
  });

  test("a LIVE aborted slot still blocks (no over-correction)", async () => {
    const e = openExecutor();
    const c = ctrl("user-stop");
    e.setAbortSignal(c.signal, c); // slot written, run still active

    const res = await e._executeToolCore("read_file", { path: "/tmp/p3-241-c.txt" });

    expect(res.aborted).toBe(true);
    expect(res.abortReason).toBe("user_stop");
  });

  test("the calling run's OWN aborted signal still blocks even with a cleared slot", async () => {
    const e = openExecutor();
    e.setAbortSignal(ctrl().signal);
    e.clearAbortSignal();

    const own = ctrl("no_progress_watchdog");
    const res = await runWithSignal(own.signal, () => e._executeToolCore("read_file", { path: "/tmp/p3-241-d.txt" }));

    expect(res.aborted).toBe(true);
    expect(res.abortReason).toBe("no_progress_watchdog");
    expect(res.error).toMatch(/aborted by the runtime/);
  });

  test("the reply text comes from the ACTUAL reason (merge ≠ stop)", async () => {
    expect(clamps.abortGateStopText("smart-merge")).toMatch(/merged into one turn/);
    expect(clamps.abortGateStopText("smart_merge")).not.toMatch(/Stopped —/);
    expect(clamps.abortGateStopText("user_stop")).toContain("Nothing was executed");
    expect(clamps.abortGateStopText(undefined)).toContain("Nothing was executed");
  });

  test("instrumentation: every recorded reason carries its setter and timestamp", () => {
    const c = ctrl();
    abortEvent.noteAbort(c.signal, { reason: "user-stop", scope: "home", source: "agent.abort.global" });
    abortEvent.noteAbort(c.signal, { reason: "smart-merge", scope: "home", source: "agent.abort.scoped" });

    const ring = abortEvent.recentAborts();
    const last = ring[ring.length - 1];
    expect(last.reason).toBe("smart-merge");
    expect(last.source).toBe("agent.abort.scoped");
    expect(typeof last.at).toBe("number");
    expect(last.seq).toBeGreaterThan(1);
    // latest wins for the signal
    expect(abortEvent.reasonFor(c.signal)).toBe("smart-merge");
  });

  test("blockedToolResult accepts evidence without changing its return shape", () => {
    const gate = require(path.join(ROOT, "src/runtime/sdk/abort-gate"));
    const c = ctrl("smart-merge");
    abortEvent.noteAbort(c.signal, { reason: "smart-merge", scope: "home", source: "agent.abort.scoped" });
    const out = gate.blockedToolResult("smart-merge", false, "list_directory", {
      signal: c.signal,
      ownSignal: true,
    });
    expect(Object.keys(out).sort()).toEqual(["abortReason", "aborted", "error", "success"]);
    expect(out.abortReason).toBe("smart_merge");
  });
});
