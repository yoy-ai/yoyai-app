"use strict";

/**
 * shell-buffer-overflow.js — [P2-1 2026-11-07 PC-automation deep review]
 *
 * THE DEFECT. `_runCommand` runs every shell command through child_process.exec
 * with `maxBuffer: 4MB`. When a command writes more than that (npm install logs,
 * a full `find /`, a big JSON dump, a long build), exec KILLS the child and calls
 * back with `error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"`. Every byte the
 * command already produced is sitting in the callback's `stdout` argument — and
 * the old code threw it away, landing in the generic exit!=0 branch, whose
 * message is about a "failed command" that never actually failed. The agent
 * reads that as "my command is wrong", re-runs the identical thing, overflows
 * again. That is the 63x/month round-trip class the ledger tracked under P2-1,
 * and it is the same defect P1 AUTO-SPILL fixed one layer up (spill only runs
 * when exec SUCCEEDS, so it could never help here).
 *
 * THE FIX, and it is deliberately two-part:
 *   1. Raise the ceiling. 4MB is small for a modern toolchain; 32MB is the new
 *      default and is env-tunable (`YOY_SHELL_MAXBUFFER_MB`, clamped 4..256) for
 *      boxes that routinely print more.
 *   2. When it STILL overflows, stop lying. The bytes we have are real output
 *      from a real command: return success with the partial text plus a note
 *      that names the ceiling and the two ways forward (redirect to a file, or
 *      narrow with head/tail/grep) — the same advice shape as the timeout path.
 *
 * Kill switch `YOY_DISABLE_SHELL_OVERFLOW_GUARD=1` restores the pre-P2-1
 * behaviour exactly: 4MB ceiling, opaque generic failure, zero new fields.
 *
 * Pure functions only — no fs, no child_process, no ToolExecutor — so the
 * contract is unit-testable without spawning anything.
 */

const MB = 1024 * 1024;

/** Pre-P2-1 ceiling, kept as the documented legacy value. */
const LEGACY_MAX_BUFFER_MB = 4;
const DEFAULT_MAX_BUFFER_MB = 32;
const MIN_MAX_BUFFER_MB = 4;
const MAX_MAX_BUFFER_MB = 256;

/**
 * True when the operator (or a default) wants the legacy opaque behaviour.
 * @param {object} [env]
 * @returns {boolean}
 */
function isOverflowGuardDisabled(env) {
  const e = env || process.env || {};
  return String(e.YOY_DISABLE_SHELL_OVERFLOW_GUARD || "") === "1";
}

/**
 * The maxBuffer ceiling in MB for this box.
 * Disabled → legacy 4MB. Otherwise env-tunable, clamped, default 32MB.
 * @param {object} [env]
 * @returns {number}
 */
function resolveMaxBufferMb(env) {
  const e = env || process.env || {};
  if (isOverflowGuardDisabled(e)) return LEGACY_MAX_BUFFER_MB;
  const raw = Number(e.YOY_SHELL_MAXBUFFER_MB);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_MAX_BUFFER_MB;
  return Math.max(MIN_MAX_BUFFER_MB, Math.min(MAX_MAX_BUFFER_MB, Math.round(raw)));
}

/**
 * @param {object} [env]
 * @returns {number} bytes for child_process.exec({ maxBuffer })
 */
function resolveMaxBufferBytes(env) {
  return resolveMaxBufferMb(env) * MB;
}

/**
 * Does this exec() error mean "we hit the byte ceiling"?
 *
 * Node uses the string code on modern runtimes; older/patched runtimes surface
 * it only as text, and the message is localised nowhere but phrased two ways —
 * so match code first, then text, and never match on a bare "maxBuffer" word
 * from an unrelated error by requiring the exceeded/kill vocabulary nearby.
 *
 * @param {any} error
 * @returns {boolean}
 */
function isBufferOverflow(error) {
  if (!error) return false;
  const code = String(error.code || "");
  if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" || code === "ENOBUFS") return true;
  const msg = String(error.message || "");
  if (!msg) return false;
  return /maxBuffer/i.test(msg) && /(exceeded|larger than|overflow|killed)/i.test(msg);
}

/**
 * Build the result the model should see when the ceiling was hit.
 *
 * The command did run and its early output is real, so this is `success: true`
 * with the partial text — reporting it as a FAILURE is what caused the rerun
 * loop. Two fields carry the rest: `overflow` (machine-readable) and `note`
 * (the human/model sentence with the fix).
 *
 * @param {{stdout?: string, stderr?: string, limitMb?: number, command?: string, env?: object}} input
 * @returns {object}
 */
function buildOverflowResult(input) {
  const { stdout, stderr, command } = input || {};
  const limitMb = Number(input && input.limitMb) || resolveMaxBufferMb(input && input.env);
  const out = String(stdout || "");
  const err = String(stderr || "").trim();
  const cmdSig = String(command || "")
    .trim()
    .split("\n")[0]
    .slice(0, 200);

  const head = 3000;
  const tail = 1500;
  const body =
    out.length <= head + tail + 200
      ? out
      : out.slice(0, head) +
        "\n\n[…] PARTIAL — buffer ceiling hit at " +
        limitMb +
        "MB; the command was stopped mid-write, output above/below is what it managed to produce. […]\n\n" +
        out.slice(-tail);

  const note =
    "Output exceeded the " +
    limitMb +
    "MB capture ceiling, so the command was stopped early. This is NOT a command failure — " +
    "what you see is its real partial output. Do not re-run it identically; it will hit the same wall. " +
    "Either (a) redirect the output to a file and read_file the section you need " +
    "(e.g. `cmd > /tmp/out.txt 2>&1` then `tail -100 /tmp/out.txt`), or " +
    "(b) narrow it in the pipe (`| tail -200`, `| grep -m50 pattern`).";

  return {
    success: true,
    stdout: body,
    stderr: err,
    overflow: { limitMb, capturedChars: out.length, truncated: out.length > head + tail + 200 },
    note: note + (cmdSig ? "\n[cmd] " + cmdSig : ""),
  };
}

module.exports = {
  MB,
  LEGACY_MAX_BUFFER_MB,
  DEFAULT_MAX_BUFFER_MB,
  MIN_MAX_BUFFER_MB,
  MAX_MAX_BUFFER_MB,
  isOverflowGuardDisabled,
  resolveMaxBufferMb,
  resolveMaxBufferBytes,
  isBufferOverflow,
  buildOverflowResult,
};
