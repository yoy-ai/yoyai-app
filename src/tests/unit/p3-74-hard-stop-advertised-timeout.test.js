// [guard-drift re-anchor 2026-12-23 — fix/rootcause-exec-env-1223] src/tool-handlers/shell-exec-engine-family.js touched (exec-env failure classes blocked); no byte/geometry assertion in this file moved — suite re-run green.
/**
 * p3-74-hard-stop-advertised-timeout.test.js — [P3-74 2026-10-29]
 *
 * A tool timeout the caller is told about must also be a timeout the caller
 * EXPERIENCES. It was not.
 *
 * Fleet evidence (400 failure rows, Brian + DavidParker, 2026-10-25 → 10-29):
 * 37 `Command timed out after N seconds` rows, of which 8 overran the advertised
 * number by more than 1.5× — worst cases 4.7×/7.7×/8.7×:
 *
 *   2026-10-26T14:44:32Z  "timed out after 120 seconds"  elapsed 924793 ms (15 min)
 *   2026-10-27T14:50:49Z  "timed out after 120 seconds"  elapsed 1042727 ms (17 min)
 *   2026-10-29T00:13:34Z  "timed out after 300 seconds"  elapsed 1025563 ms (17 min)
 *
 * Mechanism (reproduced below, not theorised): exec's own `timeout` option
 * sends SIGTERM to the DIRECT child and nothing else. A child that ignores or
 * defers SIGTERM — `trap '' TERM`, an npx/vitest supervisor, a foreground
 * server — keeps the exec callback pending, so the tool call (and the agent's
 * whole turn) hangs for as long as that process lives. The old code only
 * SIGKILLed at timeout+5 s; it never settled the promise, so the agent still
 * waited minutes, and the message it finally got blamed "a slow command".
 *
 * Also pinned: the hard-kill timer used to be left armed on the success path and
 * gated on `child.killed`, which stays false after a NATURAL exit — so a command
 * that finished in 1 s was still `child.kill("SIGKILL")`ed 125 s later (a dead
 * pid is an ESRCH no-op, a recycled pid is an innocent process).
 */
const os = require("os");
const path = require("path");
const fs = require("fs");
const { exec } = require("child_process");
const { ToolExecutor } = require("../../tool-executor");

const SRC = fs.readFileSync(path.join(__dirname, "../../tool-handlers/shell-exec-engine-family.js"), "utf8"); // [AME C592] engine band moved verbatim; guard follows

// ONE owner for the fixture shape: `/bin/bash -c "trap '' TERM; <payload>"`.
// Hand-rolled twice before. The payload stays explicit per call site: the `echo`
// tail is NOT interchangeable — it runs after the 1 s exec timeout has already
// fired, so the write hits a torn-down pipe and bash dies SIGPIPE instead of
// exiting 0, which would flip the negative control.
const trapIgnoresTerm = (payload) => `/bin/bash -c "trap '' TERM; ${payload}"`;
const IGNORES_TERM = trapIgnoresTerm("sleep 20; echo never");

// ONE owner for the budget arithmetic. The engine hard-stops at
// `_SHELL_TIMEOUT_MS + GRACE_MS`, so the timing band, the advertised-seconds
// assertion in the message and the wiring pin are all downstream of these two
// numbers — they used to be hand-spelled as 9000 / 16000 / "5s" / 5000 in four
// places, so moving the grace silently left three of them asserting the old one.
const BUDGET_S = 5;
const GRACE_MS = 5000;
const STOP_MS = BUDGET_S * 1000 + GRACE_MS; // ≈10 s: budget + grace, not a second opinion

// ONE owner for the executor — and it must NOT be built inside the stopwatch.
// ToolExecutor's `_initCore` eagerly requires the safety manager and vision router
// (the "init degraded" lines in this file's stderr), and under a full-suite run
// (17 k tests, ~0 free RAM) that cold module load measured ~8 s. The 2026-11-29
// 06:03 batch therefore read 18 045 ms against the 16 000 ms band while the engine
// itself reported "still running 10s" — the hard stop was punctual; the harness was
// late to the start line. Warm it once, outside the measured window, so this file
// measures the budget arithmetic it claims to test.
let _executor = null;
function executor() {
  if (!_executor) {
    _executor = new ToolExecutor({ dataDir: path.join(os.tmpdir(), "p3-74-hard-stop-t") });
  }
  return _executor;
}

async function shell(args) {
  return executor()._caseDesktopCoreFamily("shell_exec", args);
}

// TODO(windows-variant): unix shell fixtures — needs Windows harness variant (Ivan/Jason lane, flagged to Charles)
describe.skipIf(process.platform === "win32")("P3-74 — advertising a timeout we do not honour", () => {
  // ONE owner: a 20 s SIGTERM-ignoring child costs ~10 s wall clock, and two tests
  // ran this SAME experiment separately — 20 s of a 25 s file. Run once, assert twice.
  let hardStop = null,
    hardStopMs = 0;
  beforeAll(async () => {
    // Pay the one-time ToolExecutor/module load before the stopwatch starts.
    const warm = await shell({ command: "echo p3-74-warm" });
    if (!warm || warm.success !== true) {
      throw new Error(`p3-74 warm-up failed: ${JSON.stringify(warm)}`);
    }
    const t = Date.now();
    hardStop = await shell({ command: IGNORES_TERM, timeout: BUDGET_S });
    hardStopMs = Date.now() - t;
  }, 40000);

  test("negative control: exec's own timeout does NOT bound a SIGTERM-ignoring child", async () => {
    const t = Date.now();
    let err = undefined;
    await new Promise((resolve) => {
      exec(trapIgnoresTerm("sleep 4"), { timeout: 1000, shell: "/bin/bash" }, (e) => {
        err = e;
        resolve();
      });
    });
    const ms = Date.now() - t;
    // 1 s budget, 4 s wall clock: this is the bug the tool used to inherit —
    // and worse, exec reported SUCCESS, so nothing in the result said the
    // 1 s budget had been blown at all.
    expect(ms).toBeGreaterThanOrEqual(3000);
    expect(err).toBeNull();
  }, 30000);

  test("shell_exec settles at budget + 5 s, not when the child feels like exiting", () => {
    expect(hardStop.success).toBe(false);
    // old behaviour: the 20 s child decided (or never) — new: hard stop at ~10 s
    expect(hardStopMs).toBeGreaterThanOrEqual(STOP_MS - 1000);
    expect(hardStopMs).toBeLessThan(STOP_MS + 6000); // +6 s scheduler slop, not a second budget
    expect(hardStop.error).toContain("HARD-STOP");
    expect(hardStop.error).toContain("ignored SIGTERM");
    expect(hardStop.error).not.toContain("never"); // the child never got to print it
  });

  test("the hard-stop message reports the REAL elapsed and kills the 'just raise the timeout' reflex", () => {
    expect(hardStop.error).toMatch(/still running 1[01]s after the call started/);
    expect(hardStop.error).toMatch(new RegExp(`past its ${BUDGET_S}s timeout`));
    expect(hardStop.error).toMatch(/force-killed \(SIGKILL\)/);
    expect(hardStop.error).toMatch(/may still be alive/); // grandchildren are NOT reaped
    expect(hardStop.error).toMatch(/A LARGER timeout will not fix this command/);
    expect(hardStop.error).toMatch(/nohup <cmd> > \/tmp\/task\.log/);
  });

  test("a fast command is untouched (no HARD-STOP noise, no budget wait)", async () => {
    const t = Date.now();
    const r = await shell({ command: "echo p3-74-ok" });
    expect(r.success).toBe(true);
    expect(r.stdout).toContain("p3-74-ok");
    expect(Date.now() - t).toBeLessThan(5000);
    expect(String(r.stdout || "")).not.toContain("HARD-STOP");
  }, 30000);

  test("wiring: timer is cancelled on exit and may only signal a still-running child", () => {
    expect(SRC).toMatch(/let _killTimer = null;/);
    expect(SRC).toMatch(/clearTimeout\(_killTimer\)/); // no late SIGKILL after a natural exit
    expect(SRC).toMatch(/child\.exitCode === null && child\.signalCode === null/);
    expect(SRC).toMatch(new RegExp(`_SHELL_TIMEOUT_MS \\+ ${GRACE_MS}`));
    // the watchdog must settle the call, not only signal
    expect(SRC).toMatch(/_wdFired = true;[\s\S]{0,1200}resolve\(\{/);
    expect(SRC).toMatch(/if \(_wdFired\) return; \/\/ watchdog already answered/);
  });
});
