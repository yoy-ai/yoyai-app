/**
 * shell-preflight/policy-block.js — a PRE-EXECUTION policy refusal is not a
 * shell failure, and must never be dressed up as one.
 *
 * [P3-144 2026-11-01] Fleet evidence (14 h, 2026-11-01T07:00Z window):
 *
 *   13:29:32Z Brian shell_exec `ls ~/.openclaw …; echo '---LOGS---'; tail -30 ~/.openclaw/logs/*.log`
 *             → error: "🛡️ PROTECTED ZONE: This path is off-limits."
 *                      + "💡 shell preflight: `;` multi-statement lines are unreliable in this shell wrapper"
 *   13:49:17Z Brian `ls -la ~/.openclaw/ | head -25`          → PROTECTED ZONE
 *   13:49:17Z Brian `find ~/.openclaw -name '*.log'; echo …`   → PROTECTED ZONE + the same `;` hint
 *   13:51:25Z Brian `ls -dt /Users/…/.openclaw* …; echo …`     → PROTECTED ZONE + the same `;` hint
 *   13:51:33Z Brian `ls -la /Users/…/.openclaw/ 2>&1`          → PROTECTED ZONE
 *   13:52:53Z Brian `grep … /Users/…/.openclaw/openclaw.json`  → PROTECTED ZONE
 *   17:37:42Z DavidParker `ls /Users/…/.openclaw/workspace/…`  → PROTECTED ZONE + the same `;` hint
 *
 * Seven refusals, five different spellings of one protected path, and in three
 * of them the ONLY usable-looking advice was a `;` warning about a command that
 * never reached a shell. That advice is not merely useless — it is a false
 * lead: it says "your line shape broke", so the model rewrites the line shape
 * and keeps the path. Brian did exactly that and burned six turns.
 *
 * The house rule already exists for every other case where a stronger diagnosis
 * owns the failure (P3-88 osascript, P3-99 refused connect, P3-102 swallowed
 * pipe, P3-118 ssh, P3-123 startup warning, P3-106 bash syntax token): the
 * shape claims stand down. A policy refusal is the strongest instance of that
 * rule — nothing was parsed, nothing was executed, no transport was involved.
 *
 * [P3-151 2026-11-01] The same gap, one layer deeper: the executor's OWN
 * pre-spawn gate (`pyPreflight`, M2 `timeout` prefix + M5 python heredoc) returns
 * a refusal, and a user abort / declined approval returns one too — all three
 * fire before `exec()` is called, so all three were being dressed as shell-shape
 * failures. Fleet rows replayed through attachShellHints():
 *
 *   DavidParker 2026-10-28T10:00:33Z `timeout 4 security find-generic-password …;
 *     RC=$?; echo "RC=$RC"; grep …` → BLOCKED pre-spawn [M2 gate] PLUS
 *     "💡 `;` multi-statement lines are unreliable in this shell wrapper"
 *   M5 heredoc block → "multi-line heredocs are the most brittle shape here — a
 *     body that never terminates …", i.e. the hint claims the heredoc was
 *     malformed while the gate had just PROVED the body term
 *     (py_compile parsed it) — the exact opposite of the facts
 *   `Aborted by user.` / `Shell command not approved — cancelled by user.` → `;` hint
 *
 * Contract:
 *   • pure, zero dependencies, never throws
 *   • recognises ONLY outcomes that fired before a process was spawned;
 *     anything else (a real command that failed, a timeout, a killed process)
 *     is left alone
 *   • matches the FIRST non-blank line, so a stack trace that merely quotes a
 *     block message further down can never switch the hints off
 */

// The executor's pre-execution refusals. Kept as a prefix test on purpose: a
// refusal always OPENS with its marker, while a real command's stderr can
// mention one anywhere.
const _POLICY_PREFIXES = [
  "🛡️",
  "Dangerous command blocked:",
  "BLOCKED:",
  // [P3-151] pyPreflight M2/M5 gate — verbatim first words of python-preflight.js
  "BLOCKED pre-spawn",
  // [P3-151] shell-run-command.js pre-spawn abort check
  "Aborted by user.",
  // [P3-151] approval callback declined before spawn
  "Shell command not approved",
  // [P3-153 2026-11-01] child-env.js bashSyntaxCheck: `bash -n` on a temp copy,
  // rejected before the real spawn. Replaying all 18 fleet guard rows through
  // attachShellHints() added a hint to every one: 6 said "`;` multi-statement
  // lines are unreliable in this shell wrapper" about a line bash refused at
  // parse time, and 9 said "unbalanced quote/heredoc — prefer writing the script
  // to a file (save_file)" — the one thing that cannot help, because the guard
  // had just run the file check on a byte-identical copy. The guard's own message
  // now carries the decidable cause, so it owns the failure (P3-144/151 rule).
  "SHELL SYNTAX GUARD",
];

/** First non-blank line of the text a failed result carries ("" when none). */
function _firstLine(text) {
  const s = String(text || "");
  for (const line of s.split("\n")) {
    const t = line.trim();
    if (t) return t;
  }
  return "";
}

/**
 * Does this failure text open with a pre-execution policy refusal?
 *
 * @param {*} text error / output text of a failed shell result
 * @returns {boolean}
 */
function isPolicyBlockText(text) {
  if (typeof text !== "string" || text.length === 0) return false;
  const head = _firstLine(text);
  if (!head) return false;
  return _POLICY_PREFIXES.some((p) => head.startsWith(p));
}

/**
 * Was this shell result refused before it ran? Accepts the result object as the
 * tool layer hands it over — `{success:false, error}` or `{success:false, output}`
 * — and answers false for anything it does not recognise.
 *
 * @param {*} result tool result
 * @returns {boolean}
 */
function isPolicyBlockResult(result) {
  if (!result || typeof result !== "object") return false;
  if (result.success !== false) return false; // never touch a success or a skip
  if (isPolicyBlockText(result.error)) return true;
  if (typeof result.output === "string" && isPolicyBlockText(result.output)) return true;
  return false;
}

module.exports = { isPolicyBlockText, isPolicyBlockResult };
