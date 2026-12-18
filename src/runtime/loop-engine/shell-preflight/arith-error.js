/**
 * P3-176 — bash arithmetic rejected a value that is not a bare integer:
 * `syntax error in expression (error token is "…")` and
 * `syntax error: invalid arithmetic operator (error token is "…")`.
 *
 * Evidence (fleet failure logs, 5 machines, 1,000 rows 2026-10-27T19:54Z..
 * 2026-11-01T21:26Z): SIX rows carry one of these two messages, from two agents
 * (GraceRoy 4, HugoDay 2), all inside one evening 14:58Z..21:26Z — and every one
 * got the WRONG hint: "`;` multi-statement lines are unreliable in this shell
 * wrapper — split into ONE command per call."
 *
 *   GraceRoy 2026-11-01T14:58:06Z
 *     `L=$(cat /tmp/group_ame_lock); echo "age=$(( $(date +%s) - L ))s"`
 *     → bash: 1793545051 grace-roy-competitor-shift: syntax error in expression
 *       (error token is "grace-roy-competitor-shift")
 *     The lock file holds `<epoch> <label>`; the label is not arithmetic.
 *   GraceRoy 14:58 → 15:00 → 15:03 → 15:25Z: four rewrites, four same errors.
 *   HugoDay 2026-11-01T20:11:50Z
 *     `NOW=$(date +%s); BEAT_MS=$(… print(d.get('beat',''))); AGE_MS=$(( NOW*1000 - BEAT_MS ))`
 *     → bash: 1793563450.0: syntax error: invalid arithmetic operator
 *       (error token is ".0")
 *     The JSON `beat` is a float (seconds with millis); `$(( ))` is integer-only.
 *   HugoDay 21:26:54Z — the SAME `$(( NOW*1000 - BEAT ))` 75 minutes later.
 *
 * Splitting the line cannot help: bash names the exact token it refused, so the
 * `;`/`&&` shape claims are the wrong lead by construction (same one-way rule as
 * P3-79/P3-124/P3-143/P3-149/P3-150/P3-168/P3-173). The command DID run — the
 * output before the arithmetic error is real evidence.
 *
 * Measured on this host (Darwin 25.6.0, `GNU bash, version 3.2.57(1)-release`):
 *   L=$(cat f)   with f = `1793545051 grace-roy-competitor-shift`
 *     → bash: 1793545051 grace-…: syntax error in expression (error token is "grace-…")
 *   B=1793563450.0; $(( NOW*1000 - B ))
 *     → bash: 1793563450.0: syntax error: invalid arithmetic operator (error token is ".0")
 *   L=$(awk '{print int($1)}' f)   → age=24106s            (label case fixed)
 *   L=$(cut -d' ' -f1 f)           → age=24106s            (label case fixed)
 *   B=${B%%.*}; $(( NOW*1000 - B )) → 1791775593550        (float case fixed)
 *
 * Contract (additive, one-way):
 *  1. fires only when bash's OWN stderr carries `error token is "…"`;
 *  2. names the refused token and the two shapes it comes from (a file/stdout
 *     value with trailing words, or a decimal), plus the digit-only fix;
 *  3. says the command DID run and must not be re-sent unchanged — the `;`/`&&`
 *     shape claims stand down;
 *  4. silent for every other failure, including a python traceback that merely
 *     quotes the same words.
 */

/** bash 3.2 (macOS) and bash 5 both print `error token is "<junk>"`. */
const ARITH_TOKEN = /syntax error(?: in expression|: invalid arithmetic operator) \(error token is "([^"]*)"\)/;

/** The value came from a file read or a command substitution inside `$(( ))`. */
const SUBSTITUTION_INSIDE_ARITH = /\$\(\([^)]*(?:\$\(|`)/;

/** A value that is a decimal/integer-then-dot, i.e. milliseconds stored as float. */
const DECIMAL_TOKEN = /^\d*\.\d/;

/**
 * The arithmetic hint for a value bash refused, or null to stay silent.
 * @param {string} cmd raw shell command
 * @param {string} failureText wrapper + child output
 * @returns {string|null} one paragraph, or null
 */
function _arithErrorHint(cmd, failureText) {
  const out = typeof failureText === "string" ? failureText : "";
  const src = typeof cmd === "string" ? cmd : "";
  if (!src) return null;
  const m = ARITH_TOKEN.exec(out);
  if (!m) return null;
  // A python/node traceback can quote anything; only a shell command can reach
  // bash's arithmetic parser, and only `$(( … ))` gets this message.
  if (!/\$\(\(/.test(src)) return null;
  const token = (m[1] || "").trim();

  let shape;
  if (DECIMAL_TOKEN.test(token)) {
    shape =
      `\`${token}\` is a DECIMAL — \`$(( ))\` here is INTEGER-ONLY, so a millisecond timestamp stored as a float (\`1793563450.0\`) is refused at the dot. ` +
      "Truncate it first: `B=${B%%.*}` (bash 3.2-safe), or read it as an integer where it is produced (`int(...)` / `awk '{print int($1)}'`).";
  } else if (token) {
    shape =
      `\`${token}\` is leftover TEXT, not a number — the variable holds more than an epoch: a lock/marker file written as \`<epoch> <label>\` (or a \`for\`-loop line like \`done <label>\`), and \`$(cat file)\` handed the whole line to the maths. ` +
      "Keep only the digits: `L=$(awk '{print int($1)}' \"$file\")` (also survives a float), or `L=$(cut -d' ' -f1 \"$file\")`, or on a variable `L=${L%%[!0-9]*}`.";
  } else {
    shape =
      "the expression contains a token that is not a bare integer. Read the value as a number where it is produced (`awk '{print int($1)}'`, `${X%%.*}`) before it reaches `$(( ))`.";
  }

  const readNote = SUBSTITUTION_INSIDE_ARITH.test(src)
    ? " This line feeds a command substitution straight into the maths — resolve it to an integer in a separate variable first (`L=$(…); L=${L%%.*}; $(( … - L ))`), so the failing value has a name you can inspect."
    : "";

  return (
    `bash's arithmetic parser refused the value: \`$(( ))\` accepts integers only, and this expression got \`${token || "a non-integer"}\` instead. ` +
    "The text before the colon is the WHOLE expression and the quoted token is the junk it could not parse — the arithmetic is right, the VALUE is in the wrong shape. " +
    shape +
    readNote +
    " The command DID run (the output above is real) and the `;`/`&&` split advice does NOT apply here: re-sending this line unchanged will be refused for the same token. Fix the value, keep the line."
  );
}

module.exports = { _arithErrorHint, ARITH_TOKEN };
