/**
 * p3-180-per-run-abort-signal.test.js — [P3-180 2026-11-01]
 *
 * THE DEFECT: the master abort gate blocked on ONE field of a shared executor,
 * `toolExecutor._abortSignal`, which every run overwrites at start. With two
 * runs in flight the slot describes the LAST writer, never the caller:
 *
 *   mini2 Fay 2026-11-01 12:47Z — five calls blocked (`ABORT GATE: read_file
 *   blocked — reason=smart_merge`, take_screenshot, shell_exec, a11y_snapshot,
 *   perceive) over 17 s, while the run that owned those calls had a healthy
 *   controller. The mirror case is just as bad: a run whose controller WAS
 *   aborted keeps stepping because the slot holds a healthy signal, which is
 *   exactly the 11-call storm behind P3-146 (mini1 GraceRoy 2026-10-31 21:01Z).
 *
 * THE FIX: AI SDK v6 passes `options.abortSignal` — the signal of the run that
 * produced the call — to every tool `execute`. run-signal.js carries it in
 * AsyncLocalStorage for the duration of the call, and the gate asks that first.
 * The shared slot stays as the fallback for callers outside any bound tool
 * (desktop-agent, autoloop probes, direct executeTool()).
 */

const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const { ToolExecutor } = require(path.join(ROOT, "src/tool-executor"));
const { runWithSignal, currentRunSignal, bindRunSignalTool, bindRunSignalTools } = require(
  path.join(ROOT, "src/runtime/sdk/run-signal"),
);

const LEGACY = "Task stopped by user.";

/** An executor whose gates past the abort gate are open, so the assertion is
 *  about the abort gate itself and not about config/permission plumbing. */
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

describe("P3-180 run-signal — the signal follows the call, not the slot", () => {
  test("a healthy run is NOT blocked by an aborted run that wrote the slot", async () => {
    const e = openExecutor();
    const runA = ctrl("smart_merge"); // the aborted run — holds the slot (last writer)
    const runB = ctrl(); // healthy run, calling now
    e.setAbortSignal(runA.signal, runA);

    const res = await runWithSignal(runB.signal, () => e._executeToolCore("read_file", { path: "/tmp/p3-180-a.txt" }));

    expect(res.aborted).toBeUndefined();
  });

  test("an aborted run is blocked even when the slot holds another run's healthy signal", async () => {
    const e = new ToolExecutor();
    const runA = ctrl(); // healthy run — the last writer
    const runB = ctrl("user-stop"); // this caller was stopped
    e.setAbortSignal(runA.signal, runA);

    const res = await runWithSignal(runB.signal, () => e._executeToolCore("read_file", { path: "/tmp/p3-180-b.txt" }));

    expect(res.aborted).toBe(true);
    expect(res.success).toBe(false);
    expect(res.abortReason).toBe("user_stop");
    expect(res.error).toBe(LEGACY);
  });

  test("the gate blocks before any side effect — the tool body never runs", async () => {
    const e = new ToolExecutor();
    const runB = ctrl("user-preempt");
    e.setAbortSignal(ctrl().signal, { some: "other run" });

    const res = await runWithSignal(runB.signal, () =>
      e._executeToolCore("shell_exec", { command: "touch /tmp/p3-180-should-not-exist" }),
    );

    expect(res.aborted).toBe(true);
    expect(require("fs").existsSync("/tmp/p3-180-should-not-exist")).toBe(false);
  });

  test("outside any bound call the shared slot still decides (behaviour unchanged)", async () => {
    const e = new ToolExecutor();
    e.setAbortSignal(ctrl("no_progress_watchdog").signal, ctrl());

    const blocked = await e._executeToolCore("read_file", { path: "/tmp/p3-180-c.txt" });
    expect(blocked.aborted).toBe(true);
    expect(blocked.abortReason).toBe("no_progress_watchdog");
    expect(String(blocked.error)).not.toBe(LEGACY);

    const healthy = openExecutor();
    healthy.setAbortSignal(ctrl().signal, ctrl());
    const allowed = await healthy._executeToolCore("read_file", { path: "/tmp/p3-180-d.txt" });
    expect(allowed.aborted).toBeUndefined();
  });

  test("ownership: a run only inherits the slot it wrote", () => {
    const e = new ToolExecutor();
    const runA = ctrl();
    const runB = ctrl("smart_merge");
    e.setAbortSignal(runA.signal, runA);

    expect(e.getAbortSignal(runA)).toBe(runA.signal);
    expect(e.getAbortSignal(runB)).toBe(null); // never another run's abort
    expect(e.getAbortSignal()).toBe(runA.signal); // blind read = historical behaviour
  });

  test("bindRunSignalTool keeps the definition intact and scopes the signal to the call", async () => {
    const seen = [];
    const def = {
      description: "probe",
      inputSchema: { type: "object" },
      needsApproval: true,
      execute: async (args, opts) => {
        seen.push(currentRunSignal());
        return { got: args, sawSignal: !!opts && !!opts.abortSignal };
      },
    };

    const bound = bindRunSignalTool(def);
    // shared definition untouched, everything else preserved
    expect(bound).not.toBe(def);
    expect(def.execute).toBeTruthy();
    expect(bound.description).toBe("probe");
    expect(bound.inputSchema).toEqual({ type: "object" });
    expect(bound.needsApproval).toBe(true);

    const signal = ctrl().signal;
    const out = await bound.execute({ x: 1 }, { abortSignal: signal });
    expect(out.sawSignal).toBe(true);
    expect(seen[0]).toBe(signal);
    expect(currentRunSignal()).toBe(null); // no leak past the call
  });

  test("a call without an abortSignal (legacy caller) runs bound-free, no crash", async () => {
    const bound = bindRunSignalTool({ execute: async () => ({ ok: true }) });
    await expect(bound.execute({}, undefined)).resolves.toEqual({ ok: true });
    expect(currentRunSignal()).toBe(null);
  });

  test("nested sub-steps inherit the run — block_run cannot outlive its parent run's abort", async () => {
    const e = openExecutor();
    const run = ctrl("smart_merge");
    e.setAbortSignal(ctrl().signal, { other: true });

    const blockRunLike = bindRunSignalTool({
      execute: async () => {
        // what tools/block-run.js does per action: route back through the executor
        return e._executeToolCore("shell_exec", { command: "echo should-not-run" });
      },
    });

    const inner = await blockRunLike.execute({}, { abortSignal: run.signal });
    expect(inner.aborted).toBe(true);
    expect(inner.abortReason).toBe("smart_merge");
  });

  test("bindRunSignalTools leaves non-executable entries alone (no phantom tools)", () => {
    const input = { a: { execute: async () => 1 }, b: { description: "no execute" }, c: null };
    const out = bindRunSignalTools(input);
    expect(Object.keys(out)).toEqual(["a", "b", "c"]);
    expect(out.b).toBe(input.b);
    expect(out.c).toBe(null);
    expect(out.a).not.toBe(input.a);
    expect(typeof out.a.execute).toBe("function");
  });
});
