/**
 * P3-150 — `find: -exec: no terminating ";" or "+"`.
 *
 * Evidence (fleet failure logs, 14 h window 2026-10-31T21:00Z..11-01T00:00Z,
 * all five agent machines pulled): HugoDay 2026-10-31T23:15:24, :31, :34, :36
 * and :44 — FIVE identical white turns inside 90 seconds. Every one carried the
 * same generic P3-79 catch-all ("the stderr above names what failed — read it
 * and fix that step"), which is true but undecidable here: the message quotes
 * `";"`, so the model kept writing the terminator as `\";`.
 *
 * Decoded from the logged args, the actual command text ended `... {} \";`.
 * In shell that is an ESCAPED QUOTE followed by a BARE semicolon: the quote is
 * literal, the `;` is a statement separator, and find never receives a
 * terminator argument — so it aborts with exactly that message. The one-character
 * class fix (`\;` instead of `\";`) is what no hint said.
 *
 * Contract (additive, one-way — same rule as P3-79/P3-124/P3-143/P3-149):
 *  1. fires only when find's OWN stderr complains about the `-exec` terminator;
 *  2. names the correct spelling (`\;`) and the escape-free alternative (`+`);
 *  3. says the command DID run and must not be split — the `;`/`&&` shape
 *     claims in the facade are withdrawn for this failure;
 *  4. nothing fires for a find that failed for any other reason.
 */

/** find's own complaint: BSD ("-exec: no terminating"), GNU ("missing argument to `-exec'"). */
const FIND_TERMINATOR_COMPLAINT = /find:.*(?:-exec:?\s*no terminating|missing argument to\s*[`'"]?-exec)/i;

/** The logged broken spelling: backslash + quote + bare semicolon (`\";`). */
const ESCAPED_QUOTE_THEN_SEMICOLON = /\\"\s*;/;

function _findExecTerminatorHint(cmd, failureText) {
  const out = typeof failureText === "string" ? failureText : "";
  if (typeof cmd !== "string" || !/-exec\b/.test(cmd)) return null;
  if (!FIND_TERMINATOR_COMPLAINT.test(out)) return null;

  const escapedQuote = ESCAPED_QUOTE_THEN_SEMICOLON.test(cmd);
  const diagnosis = escapedQuote
    ? ' The line ends with `\\";` — that backslash escaped the QUOTE, not the semicolon, so the shell read `;` as a statement separator and find got no terminator at all. Change that one token to `\\;` (backslash immediately before the semicolon, nothing between them).'
    : " The terminator never reached find as its own argument — the shell consumed it before find ran.";

  return (
    "find rejected its own `-exec` list: `-exec` must end with a terminator the SHELL cannot eat. Write it as `\\;` — backslash then semicolon, nothing between them (`-exec wc -c {} \\;`) — or use `+` instead (`-exec wc -c {} +`), which needs no escaping and runs the command once per batch." +
    diagnosis +
    " The command DID run and find itself said this, so do NOT split the call or re-send it unchanged: the listing already produced whatever ran before `-exec`, and only the terminator spelling is wrong."
  );
}

module.exports = { _findExecTerminatorHint, FIND_TERMINATOR_COMPLAINT };
