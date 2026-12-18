/**
 * shell-exec-diag.js — [DEBT-4 STEP 1 2026-11-13 · Charles directive]
 *
 * ROOT CAUSE (DEBT-LEDGER #4): "pipe not drained" and "process hang" were
 * conflated — P3-142/129/104 all recurred because the executor recorded NO
 * facts that could tell them apart: how many bytes actually flowed, when
 * output started and when it stopped, whether the child process exited
 * before its stdio pipes closed, whether anyone wrote to stdin at all.
 *
 * STEP 1 (this module): record the facts. LOG-ONLY. Nothing here touches
 * any resolve() payload — user-facing messages stay byte-identical until
 * Step 2 decides policy from these numbers.
 *
 * Fact list (per Charles 2026-11-13 08:56):
 *   bytesOut / bytesErr      — bytes that actually flowed through the pipes
 *   firstOutputMs            — ms after spawn when the FIRST chunk arrived
 *                              (null = the child produced nothing at all)
 *   lastOutputMs             — ms after spawn when the LAST chunk arrived
 *                              (large gap vs totalMs = output stopped, hang
 *                              is AFTER last byte, i.e. pipe/wait class)
 *   stdinWroteBytes          — bytes the executor wrote to child stdin
 *                              (a filter that reads stdin and never gets EOF
 *                              blocks forever — this makes that class visible)
 *   didExit                  — the child process itself reaped ('exit' event)
 *   pipesClosed              — exec callback fired ('close' semantics:
 *                              process gone AND stdio streams ended)
 *   didExit=true + pipesClosed=false
 *                            — THE P3-74 CLASS: process exited but a pipe is
 *                              still held (grandchild/orphan holding stdout).
 *                              exitCloseGapMs = closeMs − exitMs = how long
 *                              the pipes outlived the process.
 */

function createShellExecDiag(command, t0 = Date.now()) {
  const _state = {
    bytesOut: 0,
    bytesErr: 0,
    firstOutputMs: null,
    lastOutputMs: null,
    stdinWroteBytes: 0,
    didExit: false,
    pipesClosed: false,
    exitCode: null,
    exitSignal: null,
    exitMs: null,
    closeMs: null,
    hardStop: false,
  };
  let _sawFirstChunk = false;

  return {
    /** one chunk arrived on stdout (isErr=false) or stderr (isErr=true) */
    onData(isErr, chunk) {
      if (chunk === null || chunk === undefined) return;
      const n = typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.length || 0;
      if (isErr) _state.bytesErr += n;
      else _state.bytesOut += n;
      if (n > 0) {
        const rel = Date.now() - t0;
        if (!_sawFirstChunk) {
          _state.firstOutputMs = rel;
          _sawFirstChunk = true;
        }
        _state.lastOutputMs = rel;
      }
    },

    /** executor wrote n bytes into child stdin (count them; exec rarely does) */
    onStdinWrite(n) {
      const v = Number(n) || 0;
      if (v > 0) _state.stdinWroteBytes += v;
    },

    /** child process reaped ('exit') — pipes may STILL be open after this */
    markExit(code, signal) {
      _state.didExit = true;
      _state.exitCode = typeof code === "number" ? code : null;
      _state.exitSignal = signal || null;
      _state.exitMs = Date.now() - t0;
    },

    /** exec callback / 'close' — process gone AND pipes drained */
    markClose() {
      _state.pipesClosed = true;
      _state.closeMs = Date.now() - t0;
    },

    /** P3-74 hard stop fired — promise settled by the watchdog, not by close */
    markHardStop() {
      _state.hardStop = true;
    },

    /** fact snapshot with derived exit↔close gap */
    snapshot() {
      const s = { ..._state };
      s.exitCloseGapMs = s.didExit && s.closeMs !== null && s.exitMs !== null ? s.closeMs - s.exitMs : null;
      return s;
    },

    /** single-line log record — [shell-diag][DEBT-4] prefix, grep-able */
    logLine(cmdSig) {
      const s = this.snapshot();
      return (
        "[shell-diag][DEBT-4] " +
        JSON.stringify({
          cmd: String(cmdSig || "").slice(0, 80),
          bytesOut: s.bytesOut,
          bytesErr: s.bytesErr,
          firstOutputMs: s.firstOutputMs,
          lastOutputMs: s.lastOutputMs,
          stdinWroteBytes: s.stdinWroteBytes,
          didExit: s.didExit,
          pipesClosed: s.pipesClosed,
          exitCode: s.exitCode,
          exitSignal: s.exitSignal,
          exitMs: s.exitMs,
          closeMs: s.closeMs,
          exitCloseGapMs: s.exitCloseGapMs,
          hardStop: s.hardStop,
          totalMs: Date.now() - t0,
        })
      );
    },
  };
}

module.exports = { createShellExecDiag };
