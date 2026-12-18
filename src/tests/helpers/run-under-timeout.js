/**
 * Single owner for "run a command under a wall-clock kill, report what the kill
 * observed".
 *
 * Why this exists: p3-129 (pipe buffering) and p3-142 (stdin-starved filter)
 * need the same measurement — start a command, let the tool kill it at the
 * timeout, read back `{ killed, stdout }` so an assertion can prove the window
 * produced zero bytes. The wrapper was hand-copied into both files, identical
 * apart from indentation:
 *   new Promise((resolve) => exec(cmd, { timeout: 1200, encoding: "utf8" },
 *     (err, stdout) => resolve({ killed: Boolean(err?.killed), stdout: String(stdout || "") })))
 * Two copies of a measurement are already two chances to measure differently.
 *
 * Behaviour is exactly what those two copies did: 1200ms default, utf8, `err.killed`
 * mapped to a boolean, absent stdout rendered as "". The window stays a parameter
 * so a caller that needs to widen it does not grow a third copy.
 *
 * `killed` is read off the error rather than inferred from elapsed time:
 * child_process sets `err.killed` only when it actually signalled the child, which
 * is what makes "the read never returned" a measurement and not a guess. A
 * timeout that fired without the child dying yields killed=false, and that
 * distinction is the whole assertion.
 */
const { exec } = require("node:child_process");

const DEFAULT_TIMEOUT_MS = 1200;

function runUnderTimeout(cmd, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return new Promise((resolve) =>
    exec(cmd, { timeout: timeoutMs, encoding: "utf8" }, (err, stdout) =>
      resolve({ killed: Boolean(err?.killed), stdout: String(stdout || "") }),
    ),
  );
}

module.exports = { runUnderTimeout, DEFAULT_TIMEOUT_MS };
