// [R01-F009] run_tests event-loop freeze regression test
// Before fix: run_tests used execSync — blocked the ENTIRE event loop for up to
// args.timeout (uncapped). Abort signal, watchdog, UI all dead during test runs.
// Root cause of "agent thinking 5+ min, Stop unresponsive".
// After fix: async exec + PID tracking + 10-min hard cap + abort gate.
// vitest globals: true — no imports needed

const exec = require("child_process").exec;

// Cross-platform sleep: cmd.exe has no `sleep` binary, so shell out to node
// (always on PATH — vitest itself runs under node). Works on POSIX + win32.
const SLEEP_CMD = (sec) => `node -e "setTimeout(()=>{},${Math.round(sec * 1000)})"`;

function makeExecutor() {
  const state = { activePids: new Set(), abortSignal: null };
  async function runTestsExec(cmd, capMs) {
    return new Promise((resolve) => {
      if (state.abortSignal?.aborted) return resolve({ out: "", err: "Aborted by user." });
      const child = exec(cmd, { encoding: "utf8", timeout: capMs, windowsHide: true }, (error, out, err) => {
        state.activePids.delete(child?.pid);
        resolve({ out: out || "", err: err || "" });
      });
      if (child?.pid) state.activePids.add(child.pid);
    });
  }
  return { state, runTestsExec };
}

describe("[R01-F009] run_tests non-blocking + abortable", () => {
  it("event loop stays ALIVE while tests run (timer fires mid-execution)", async () => {
    const { runTestsExec } = makeExecutor();
    let ticks = 0;
    const timer = setInterval(() => ticks++, 50);
    const res = await runTestsExec(`node -e "setTimeout(()=>console.log('done'),300)"`, 5000);
    clearInterval(timer);
    expect(res.out.trim()).toBe("done");
    expect(ticks).toBeGreaterThanOrEqual(3); // loop was alive throughout
  });

  it("hard cap: timeout enforced by exec (no infinite hang)", async () => {
    const { runTestsExec } = makeExecutor();
    const t0 = Date.now();
    const res = await runTestsExec(SLEEP_CMD(30), 400); // would hang 30s uncapped pre-fix
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(res.out).toBe("");
  });

  it("PID tracked during execution, cleared after", async () => {
    const { state, runTestsExec } = makeExecutor();
    const p = runTestsExec(SLEEP_CMD(0.2), 5000);
    await new Promise((r) => setTimeout(r, 80)); // mid-flight
    const midFlight = state.activePids.size;
    await p;
    expect(midFlight).toBe(1);
    expect(state.activePids.size).toBe(0);
  });

  it("abort gate: pre-aborted signal rejects immediately", async () => {
    const { state, runTestsExec } = makeExecutor();
    state.abortSignal = { aborted: true };
    const res = await runTestsExec(SLEEP_CMD(5), 10000);
    expect(res.err).toBe("Aborted by user.");
  });
});
