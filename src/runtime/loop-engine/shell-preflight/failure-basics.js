/**
 * shell-preflight/failure-basics.js — generic failure-shape hints.
 * [AME C477] Extracted VERBATIM from shell-preflight.js (single-change split).
 * Behaviour contract: byte-identical outputs, facade re-exports everything.
 */
const { _runsSsh } = require("./ssh");

/**
 * [P3-63 2026-10-29] Did the shell actually EXECUTE this command?
 *
 * The wrapper answers a non-zero exit with `Exit code N with no stderr. Last
 * output:\n<what the command printed>`. That text is proof the shell parsed the
 * command AND ran at least one statement — so a shape hint that blames the
 * shape (`;` / `&&`) is a false accusation, and it costs a turn: the model
 * re-sends semantically identical work split over more calls.
 *
 * Fleet evidence (14h window, both minis + this box, 169 shell_exec failures):
 * 47 rows are this exact shape, 10 of them were told "`;` multi-statement lines
 * are unreliable in this shell wrapper" by a `;` chain that had just printed
 * every statement's output, and 18 were told an `&&` chain "hides which one
 * broke" when the chain was fine and the exit code belonged to the last test.
 * Representative row (Brian 13:55Z): `ls ~/YOY/ ; echo --- ; for d in …; do
 * [ -d "$d/.git" ] && …; done` → 20 lines of directory listing + exit 1 (the
 * final `[ -d ]` was false). Nothing was wrong with the `;`.
 *
 * Conservative by design (same rule as P3-40/P3-43): no failure text, or any
 * parse-error signature in the text, means NO claim — the old hints stay.
 * @param {string} out failure text
 * @returns {boolean} true when the text proves the command ran
 */
function _commandRan(out) {
  if (typeof out !== "string" || out.length === 0) return false;
  if (
    /syntax error|unexpected token|unexpected EOF|parse error|bad substitution|command not found|Cannot execute|unbalanced|unexpected end of file/i.test(
      out,
    )
  ) {
    return false;
  }
  return /Exit code \d+[^\n]*Last output:/i.test(out);
}

/**
 * [P3-79 2026-10-29] Did the CHILD's stderr come back and name the failing step?
 *
 * P3-63 taught the shape hints to stand down for the wrapper's other honest
 * shape (`Exit code N with no stderr. Last output:`). It missed this one: when
 * stderr is non-empty the failure text is
 *   `<the child's stderr>\n[cmd] Command failed: <cmd>`
 * so the first line IS the answer, and "hides which one broke" is a false
 * accusation that costs a turn — worse, "split into separate calls" destroys
 * the `cd` that made the relative path valid.
 *
 * Fleet evidence (all logs, 4 agents): 26 of the 42 rows carrying the `&&` hint
 * are this shape. David 2026-10-29T00:23:02Z is canonical:
 *   `cd ~/YOY/deploy-main && wc -l runtime/path-suggest.js && grep …`
 *   → `wc: runtime/path-suggest.js: open: No such file or directory`
 * The real cause (the file does not exist) was already in the text.
 *
 * Same conservative rule as P3-40/P3-43/P3-63: no failure text, or any
 * parse/shell-level signature in the text, means NO claim.
 * @param {string} out failure text
 * @returns {boolean} true when the child's own stderr names the broken step
 */
function _stderrNamesStep(out) {
  if (typeof out !== "string" || out.length === 0) return false;
  if (/with no stderr/i.test(out)) return false; // the wrapper is speaking, not the child
  if (/Command timed out after|BLOCKED pre-spawn|killed after \d+/i.test(out)) return false; // not a chain problem
  if (
    /syntax error|unexpected token|unexpected EOF|parse error|bad substitution|command not found|Cannot execute|unbalanced|unexpected end of file/i.test(
      out,
    )
  ) {
    return false;
  }
  return /\[cmd\] Command failed:/.test(out);
}

/**
 * Detect known-bad shell patterns and return teaching hints.
 * @param {string} cmd raw shell command
 * @param {{platform?:string}} [opts]
 * @param {string} [failureText] the failure output, when the caller has it —
 *   lets the heredoc advice be evidence-based instead of a blanket claim
 * @returns {string[]} hints (empty array = nothing to say)
 */
// ───────────────────────────────────────────────────────────────────────────
// [P3-43 2026-10-28] An EMPTY `$(…)` substitution turns a correct-looking
// command into a malformed one, and the tool blames the syntax.
// Fleet evidence — 5 rows / 3 agents / 48h, ALL one shape (byte-exact):
//   `N=$(grep -n "<symbol>" <file> | head -1 | cut -d: -f1); sed -n "${N},$((N+40))p" <file>`
//   → `sed: 1: ",40p": invalid command code ,`  (,45p / ,25p / ,+40p / ,+70p)
// The pattern was simply not in that file (the big files here were split into
// mixins, so the symbol had moved): grep printed nothing, `$((N+40))` treated
// the empty N as 0, and sed received a range that STARTS with a comma. The
// message never says "your grep matched nothing", so the agent retried the same
// sed with another offset (22:44:04 → 22:44:27, 23s apart) — a pure white turn.
// Re-verified locally: `sed -n '2,+2p'` WORKS on BSD sed, so the relative range
// is not the culprit and the hint must not claim it is — only the empty start
// line is. Failure-text gated (like P3-40): no failure text, no claim.
// ───────────────────────────────────────────────────────────────────────────
// [P3-123 2026-10-31] A shell's own STARTUP warning is not a diagnosis.
//
// Eric, 2026-10-30T14:48:07Z / 14:48:20Z / 14:49:17Z (OSWorld beat, three tries
// inside 70 s): the ENTIRE stderr was one line —
//   `your 131072x1 screen size is bogus. expect trouble`
// which bash prints at startup from the terminal geometry it was handed. It
// names no file, no step and no exit status, and it repeats byte-identically on
// every re-run. All three rows got "this command DID run and the stderr above
// names what failed ... read it and fix that step" — an instruction to act on a
// line nobody can act on, so the only remaining move is to re-send the same
// call (Eric then abandoned the stdin channel and burned the next turn on a
// base64 payload that broke its own quoting).
//
// Contract (same one-way rule as P3-40/P3-79/P3-86/P3-102): fires only when the
// wrapper reported a failure AND every non-empty line of the child's stderr is
// one of these benign startup notices. One real line anywhere withdraws it.
const _BENIGN_STARTUP_WARNINGS = [
  /^your \d+x\d+ screen size is bogus\. expect trouble$/i,
  /^bash: no job control in this shell\.?$/i,
  /^bash: cannot set terminal process group \(-\d+\): .*$/i,
  /^stdin: is not a tty$/i,
  /^Pseudo-terminal will not be allocated because stdin is not a terminal\.$/i,
  /^Warning: Permanently added .* to the list of known hosts\.$/i,
];

/**
 * The benign startup notices that make up the WHOLE of the child's stderr.
 * @param {string} out failure text
 * @returns {string|null} the first such line, or null when anything real is there
 */
function _benignStartupWarnings(out) {
  if (typeof out !== "string" || out.length === 0) return null;
  if (!/\[cmd\] Command failed:/.test(out)) return null; // not the child's stderr coming back
  const head = out.split("[cmd]")[0].split("\u{1F4A1}")[0];
  const lines = head
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;
  let first = null;
  for (const line of lines) {
    if (!_BENIGN_STARTUP_WARNINGS.some((re) => re.test(line))) return null;
    if (first === null) first = line;
  }
  return first;
}

/**
 * What to say when the only stderr is a shell startup warning.
 * @param {string} warn the quoted warning line
 * @param {string} cmd raw shell command
 * @returns {string} hint text
 */
function _startupWarningHint(warn, cmd) {
  const secondHalf = _runsSsh(cmd)
    ? "A shell can only report a screen size when a terminal was handed to it, and with a terminal on stdin your script does not arrive the way `bash -s` reads it — so do ONE re-run with no PTY: `ssh -T <host> 'bash -s' < /path/script.sh`, and put `; echo \"== rc=$?\"` after each step inside the script so the failing step names itself. "
    : 'Do ONE re-run that makes each step report itself (`; echo "== rc=$?"` after every step, or run the script with `bash -x`). ';
  return (
    `\`${warn}\` is bash's own STARTUP warning about the terminal geometry it was handed — it is printed before your first command, ` +
    "it names no file, no step and no exit status, and it will read identically on every re-run. " +
    "It is also the ONLY line stderr contained, so the exit status is your sole signal about what actually failed. " +
    secondHalf +
    "Re-sending the same call unchanged cannot produce a different result."
  );
}

function _emptySedRangeHint(cmd, out) {
  if (!/sed:\s*\d+:\s*",/.test(out)) return null;
  const src = typeof cmd === "string" ? cmd : "";
  if (!/\$\(/.test(src)) {
    return (
      'sed got a range that STARTS with a comma (the error quotes it as `",…p"`), which BSD sed rejects. ' +
      "A leading comma means the start line was missing — pass both ends explicitly: `sed -n '120,160p' <file>`."
    );
  }
  const arith = /\$\(\(\s*([A-Za-z_]\w*)\s*\+\s*(\d+)\s*\)\)/.exec(src);
  const grepSrc = /\$\(\s*[^)]*\bgrep\b/.test(src);
  const who = grepSrc
    ? "`grep -n <pattern> <file>` inside `$(…)` matched NOTHING"
    : "the `$(…)` substitution printed nothing";
  const why = grepSrc
    ? " — the pattern is not in that file (the large files here were split into mixins, so the symbol may have moved)"
    : "";
  const arithNote = arith
    ? ` \`$(( ${arith[1]} + ${arith[2]} ))\` then treated the empty \`${arith[1]}\` as 0, so the range collapsed to \`,${arith[2]}p\``
    : "";
  return (
    `the substitution was EMPTY: ${who}${why}, so sed received a range starting with a comma and BSD sed rejects it${arithNote}. ` +
    "Do NOT retry the same sed — run that `grep` on its own first and read the 0-hit result, then hard-code the line number it prints (`sed -n 'A,Bp' <file>`)."
  );
}

module.exports = {
  _commandRan,
  _stderrNamesStep,
  _BENIGN_STARTUP_WARNINGS,
  _benignStartupWarnings,
  _startupWarningHint,
  _emptySedRangeHint,
};
