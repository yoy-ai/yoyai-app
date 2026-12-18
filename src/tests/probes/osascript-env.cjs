/**
 * Single owner of "can this box run real-machine osascript smoke?" — debt 3.0
 * (u3-download-os-guards + u3-mac-modal-guard): both E1 smokes died with a bare
 * `Command failed: /usr/bin/osascript …` on the unattended runner. E1 used to
 * tolerate assistive denials by regexing execFile err.message only — but
 * osascript's stderr arrives in the separate callback arg (proved live: -1719
 * execution errors APPEND to message, session-level failures and SIGTERM hangs
 * do not), so the tolerance regex read 0 bytes and every environment denial
 * surfaced as a hard FAIL.
 *
 * Skip classes (environment-caused, never probe defects):
 *   timeout SIGTERM (no GUI session to answer) · -1719 assistive TCC denial ·
 *   -1743 not authorized to send Apple events · -600 app isn't running /
 *   can't be launched · -10810 launch failure · silent non-zero (no stdout and
 *   no stderr to classify = session-level failure).
 * A genuine script defect (syntax / object execution error, e.g. -2753, -2700,
 * -1728 "Can't get X") still FAILS — and now carries its stderr in the
 * assertion message instead of hiding it.
 */
"use strict";

const ENV_RE =
  /-1719|-1743|-600\b|-10810|not allowed assistive|assistive access|not authorized to send apple events|can'?t be launched/i;

function envSkipReason(err, stderr, stdout) {
  if (!err) return "";
  const msg = String(err.message || "");
  const errOut = String(stderr || "");
  const stdOut = String(stdout || "");
  if (err.killed || err.signal === "SIGTERM")
    return "osascript hung >timeout (unattended: no GUI session) — " + msg.trim();
  if (ENV_RE.test(msg + "\n" + errOut))
    return "osascript denied by environment — " + (errOut.trim() || msg.trim());
  if (!errOut.trim() && !stdOut.trim())
    return "osascript exited non-zero with no stdout/stderr (session-level failure) — " + msg.trim();
  return "";
}

module.exports = { envSkipReason };
