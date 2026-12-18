/**
 * debt4-shell-exec-diag.test.js — [DEBT-4 STEP 1 2026-11-13 · Charles directive]
 *
 * Four behaviors the executor never recorded (ledger #4 — P3-142/129/104):
 *   1. 完全冇輸出              no output at all
 *   2. 有部分輸出              partial output, then silence
 *   3. filter 讀 stdin         stdin-blocking filter (writes counted, never EOF'd)
 *   4. process exit 但 pipe 未關  exit/close gap (the P3-74 grandchild class)
 */

const { createShellExecDiag } = require("../../runtime/shell-exec-diag");

describe("DEBT-4 Step 1: shell exec fact diagnostics (log-only)", () => {
  test("1. no output: bytes stay 0, firstOutputMs/lastOutputMs stay null", () => {
    const d = createShellExecDiag("sleep 30");
    d.markExit(null, "SIGKILL");
    d.markClose();
    const s = d.snapshot();
    expect(s.bytesOut).toBe(0);
    expect(s.bytesErr).toBe(0);
    expect(s.firstOutputMs).toBeNull();
    expect(s.lastOutputMs).toBeNull();
    expect(s.didExit).toBe(true);
    expect(s.pipesClosed).toBe(true);
    expect(s.exitCode).toBeNull(); // killed by signal → no exit code
    expect(s.exitSignal).toBe("SIGKILL");
    expect(s.hardStop).toBe(false);
  });

  test("2. partial output: firstOutputMs stamps once, lastOutputMs advances, bytes count", () => {
    const d = createShellExecDiag("head -c 11 big.log; sleep 5");
    d.onData(false, "hello "); // 6 bytes
    const first = d.snapshot().firstOutputMs;
    d.onData(false, "world"); // 5 bytes
    const mid = d.snapshot();
    d.onData(true, "warn: partial\n");
    const s = d.snapshot();
    expect(typeof first).toBe("number");
    expect(mid.firstOutputMs).toBe(first); // first stamp never moves
    expect(mid.lastOutputMs).toBeGreaterThanOrEqual(mid.firstOutputMs);
    expect(s.bytesOut).toBe(11); // 6 + 5, byte-accurate
    expect(s.bytesErr).toBe(Buffer.byteLength("warn: partial\n"));
    expect(s.lastOutputMs).toBeGreaterThanOrEqual(s.firstOutputMs);
    expect(s.stdinWroteBytes).toBe(0);
  });

  test("3. filter reads stdin (blocking class): every stdin write is counted", () => {
    const d = createShellExecDiag("grep pattern | cat");
    d.onStdinWrite(Buffer.byteLength("line one\n"));
    d.onStdinWrite(Buffer.byteLength("line two\n"));
    // filter never gets EOF — child still alive, nothing exited yet
    const s = d.snapshot();
    expect(s.stdinWroteBytes).toBe(Buffer.byteLength("line one\nline two\n"));
    expect(s.didExit).toBe(false);
    expect(s.pipesClosed).toBe(false);
    expect(s.exitCloseGapMs).toBeNull(); // cannot exist before both events
  });

  test("4. process exit but pipe not closed (P3-74 class): didExit true while pipesClosed false, gap computed on close", () => {
    const d = createShellExecDiag("node script-with-detached-grandchild.js");
    d.onData(false, "bye\n");
    d.markExit(0, null);
    const s0 = d.snapshot();
    expect(s0.didExit).toBe(true);
    expect(s0.pipesClosed).toBe(false); // THE conflation: process gone, pipe still held
    expect(s0.exitCloseGapMs).toBeNull();
    d.markClose();
    const s1 = d.snapshot();
    expect(s1.pipesClosed).toBe(true);
    expect(s1.exitCloseGapMs).toBeGreaterThanOrEqual(0);
    expect(s1.closeMs).toBeGreaterThanOrEqual(s1.exitMs);
    expect(s1.exitCode).toBe(0);
  });

  test("log line carries every Charles-required field (grep-able, log-only)", () => {
    const d = createShellExecDiag("echo hi");
    d.onData(false, "hi\n");
    d.markExit(0, null);
    d.markClose();
    const line = d.logLine("echo hi");
    expect(line.startsWith("[shell-diag][DEBT-4] ")).toBe(true);
    for (const f of [
      "bytesOut",
      "bytesErr",
      "firstOutputMs",
      "lastOutputMs",
      "stdinWroteBytes",
      "didExit",
      "pipesClosed",
    ]) {
      expect(line).toContain('"' + f + '":');
    }
  });
});
