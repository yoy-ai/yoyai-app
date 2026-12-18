/**
 * P3-173 — `grep`/`sed`: "maximum repetition exceeds 255".
 *
 * Evidence (fleet failure logs pulled from all six agent machines, 1,200 rows
 * 2026-10-27T14:30Z..2026-11-01T20:04Z): SIX rows carry this complaint, from two
 * agents, and every one of them got only the P3-79 catch-all ("the stderr above
 * names what failed — read it and fix that step"). That sentence is true and
 * undecidable here: the stderr names a NUMBER, not a mistake the model can see,
 * because the pattern looks perfectly ordinary.
 *
 *   Fay 2026-11-01T17:41:37Z  grep -o '<header class="site">.\{0,400\}' "$f"
 *   Fay 2026-11-01T19:49:24Z  grep -o '<header class="nav3">.\{0,700\}' index.html
 *   Fay 2026-11-01T18:50:48Z  … | sed 300-bound truncation (s/…/\1…/)
 *   Fay 2026-11-01T19:36:22Z  … | the SAME sed truncation, 46 min later
 *   an agent 2026-11-01T17:17:49Z  grep -o '.\{300\}example\.com.\{300\}'
 *   an agent 2026-11-01T19:10:30Z  grep -o '<url>.\{0,400\}' ps.xml
 *
 * The 18:50 → 19:36 repeat is the white turn this hint exists to stop: the model
 * retyped the identical quantifier because nothing told it the bound itself is
 * illegal on this platform.
 *
 * MEASURED on this host (Darwin 25.6.0, `grep (BSD grep, GNU compatible)
 * 2.6.0-FreeBSD`, /usr/bin/sed):
 *   grep -o '.\{300\}' f   → rc 2  grep: maximum repetition exceeds 255
 *   grep -Eo '.{300}' f    → rc 2  SAME message — `-E` does NOT lift the cap
 *   grep -Eo '.{255}' f    → works
 *   sed with a 256-bound truncation → rc 1  RE error: maximum repetition exceeds 255
 *   perl -ne 'print "$1\n" if /(.{300})/' f → works
 *   rg -o '.{300}' f       → works (ripgrep 15.1.0; NOT installed on mini2)
 *   cut -c1-300 f          → works (no regex involved)
 *
 * So the actionable facts are: the ceiling is 255 for BOTH BRE and ERE, `-E`
 * cannot rescue it, and the pattern dies before any input is read — the empty
 * output is not evidence about the file.
 *
 * Contract (additive, one-way — same rule as P3-79/124/143/149/150/168):
 *  1. fires only when grep/sed's OWN stderr says "maximum repetition exceeds";
 *  2. names the offending bound from the command when it can be recovered, and
 *     the platform ceiling that rejected it;
 *  3. gives fixes that are measured to work here (≤255, perl, rg-if-present,
 *     `cut` for truncation) and says `-E` does not help;
 *  4. says the command DID run and only this one pattern was rejected;
 *  5. stays silent for any other grep/sed failure (no-match exit 1, missing
 *     file, bad option).
 */

/** BSD grep/sed's own complaint. Both spellings carry the ceiling verbatim. */
const BSD_REPEAT_COMPLAINT = /maximum repetition exceeds (\d+)/i;

/** `\{300\}`, `{0,400}`, `\{300,\}` — the quantifier shapes that can exceed the cap (BRE escapes the braces). */
const REPEAT_QUANTIFIER = /\\?\{(\d[\d,]*)\\?\}/g;

/** The quantifier whose bound is illegal, as it was actually typed. */
function _offendingQuantifier(cmd, ceiling) {
  if (typeof cmd !== "string") return null;
  REPEAT_QUANTIFIER.lastIndex = 0;
  let worst = null;
  for (const m of cmd.matchAll(REPEAT_QUANTIFIER)) {
    // `{300}` / `{0,400}` / `{300,}` — one flat literal is captured and the
    // low/high halves are split here (one owner for the shape, no nesting).
    const hasComma = m[1].includes(",");
    const [lowPart, highPart] = hasComma ? m[1].split(",") : [m[1], null];
    const low = Number(lowPart);
    const high = !hasComma ? low : highPart === "" ? Infinity : Number(highPart);
    if (Number.isNaN(low) || Number.isNaN(high)) continue;
    const bound = hasComma && highPart === "" ? low : Math.max(low, high);
    if (bound <= ceiling) continue;
    if (!worst || bound > worst.bound) worst = { token: m[0], bound, low, high };
  }
  return worst;
}

function _grepRepeatLimitHint(cmd, failureText) {
  const out = typeof failureText === "string" ? failureText : "";
  const complaint = out.match(BSD_REPEAT_COMPLAINT);
  if (!complaint) return null;
  const ceiling = Number(complaint[1]) > 0 ? Number(complaint[1]) : 255;
  const bad = _offendingQuantifier(cmd, ceiling);

  const named = bad
    ? `The illegal bound is ${bad.bound} in \`${bad.token}\` — the number itself is what got rejected, so shortening the surrounding pattern will not help.`
    : "The illegal part is a repeat count above 255 in one of the `\\{n\\}` / `{n}` quantifiers.";

  return (
    `\`grep\` and \`sed\` on macOS are BSD, and their regex engine caps every repeat count at ${ceiling} (\`RE_DUP_MAX\`): ` +
    `\`{${ceiling + 1}}\` and up can never compile here, and \`-E\` does NOT lift it (\`grep -Eo '.{300}'\` fails with this same message). ` +
    named +
    " The pattern died before any input was read, so the empty output says NOTHING about the file — the command DID run and only this one pattern was rejected." +
    ` Fixes measured to work on this platform: lower every count to ≤${ceiling} (\`grep -o '.\\{0,${ceiling}\\}'\`); ` +
    "or, when you genuinely need more context, use a tool without the cap — `perl -ne 'print \"$1\\n\" if /(.{400})/' <file>` (perl ships with macOS) " +
    "or `rg -o '.{400}' <file>` where ripgrep is installed. " +
    `If the goal was only to TRUNCATE a long line (that \`sed 's/\\(.\\{n\\}\\).*/\\1…/'\` shape), \`cut -c1-${ceiling}\` needs no regex at all. ` +
    "Do not re-send the same pattern unchanged: the number is the bug."
  );
}

module.exports = { _grepRepeatLimitHint, BSD_REPEAT_COMPLAINT };
