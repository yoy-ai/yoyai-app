/**
 * shell-preflight/quote-balance.js — quote parity the way BASH counts it.
 * Pure, zero dependencies, never throws.
 *
 * [P3-167 2026-11-01 fleet audit] Two independent defects, one root cause: the
 * fleet's quote counter was context-blind.
 *
 * 1. `_oddUnescapedQuotes()` in runtime/child-env.js gated the `bash -n` guard by
 *    skipping the character AFTER every backslash, everywhere. That is right
 *    outside quotes and inside "…", and WRONG inside '…', where a backslash is a
 *    LITERAL character: `\'` does not escape the apostrophe, it CLOSES the
 *    string. So the exact shape that breaks most often was the one shape the
 *    guard waved through.
 *
 *    Fleet row, Brian 2026-11-01T10:00:21Z:
 *      osascript -e 'tell application "Google Chrome" to execute front window\'s
 *                    active tab javascript "document.body.innerText…"'
 *    The counter saw 3 raw `'` minus the "escaped" one = 2 = even ⇒ no pre-flight
 *    ⇒ a real /bin/bash parse error ⇒ the model got "unbalanced quote/heredoc —
 *    prefer writing the script to a file (save_file)", which cannot help: the
 *    bytes are already the problem.
 *
 *    Replaying every quote-shaped row in the 6-agent failure logs (45 rows,
 *    2026-10-27..11-01): the context-blind counter would have pre-flighted 23,
 *    the scanner below pre-flights 27 — the 4 extra rows are the `\'`-in-'…'
 *    family (Brian 11-01, Eric 10-27, GraceRoy 11-01 ×2), every one of which
 *    reached bash and died at parse time.
 *
 * 2. Once such a row DOES reach bash, the hint it received (shell-preflight.js
 *    "unbalanced quote/heredoc — prefer writing the script to a file") is the
 *    P3-50/P3-153 mistake again: a file does not repair a quote. The hint text
 *    now names the quote bash could not pair, and names the `\'` trap with its
 *    line:column when that is what opened the hole.
 */

const _QUOTE_NAMES = { "'": "single quote (')", '"': 'double quote (")', "`": "backtick (`)" };

/**
 * Walk a shell command tracking quote state exactly as bash parses it.
 * Outside quotes and inside "…"/`…` a backslash escapes the next character;
 * inside '…' it does not.
 *
 * @param {*} command raw command text
 * @returns {{state: (null|"'"|'"'|"`"), openIndex: number}} the quote still open
 *   at end of input (state null when every quote paired) and where it opened
 */
function scanQuotes(command) {
  const s = command == null ? "" : String(command);
  let state = null;
  let openIndex = -1;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (state === null) {
      if (c === "\\") {
        i++; // outside quotes a backslash escapes the next character
        continue;
      }
      if (c === "'" || c === '"' || c === "`") {
        state = c;
        openIndex = i;
      }
      continue;
    }
    if (state === "'") {
      // bash: backslash is NOT special inside single quotes — `\'` closes it.
      if (c === "'") state = null;
      continue;
    }
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === state) state = null;
  }
  return { state, openIndex };
}

/**
 * Does `command` end with `q` unclosed? Bash-accurate replacement for the old
 * escape-skipping parity count.
 *
 * @param {*} command raw command text
 * @param {string} q quote character to test
 * @returns {boolean}
 */
function isUnbalanced(command, q) {
  return scanQuotes(command).state === q;
}

/**
 * The `\'` trap: a backslash-apostrophe INSIDE a single-quoted string. Bash
 * treats the backslash literally, so the apostrophe ends the string and every
 * quote after it flips. This is the single most common hand-written shape that
 * the old counter mis-scored as balanced.
 *
 * @param {*} command raw command text
 * @returns {{index: number, snippet: string}|null} offset of the backslash
 */
function backslashQuoteTrap(command) {
  const s = command == null ? "" : String(command);
  let state = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (state === null) {
      if (c === "\\") {
        i++;
        continue;
      }
      if (c === "'" || c === '"' || c === "`") state = c;
      continue;
    }
    if (state === "'") {
      if (c === "'") {
        state = null;
        continue;
      }
      if (c === "\\" && s[i + 1] === "'") {
        return { index: i, snippet: s.slice(Math.max(0, i - 24), i + 12) };
      }
      continue;
    }
    if (c === "\\") {
      i++;
      continue;
    }
    if (c === state) state = null;
  }
  return null;
}

/** 1-based line:column for an offset in the command text. */
function lineCol(command, index) {
  const s = command == null ? "" : String(command);
  if (index < 0 || index > s.length) return null;
  let line = 1;
  let col = 1;
  for (let i = 0; i < index; i++) {
    if (s[i] === "\n") {
      line++;
      col = 1;
    } else col++;
  }
  return { line, col };
}

/**
 * Runtime hint for a command that ALREADY reached bash and died on an unpaired
 * quote ("unexpected EOF while looking for matching `''"). Replaces the generic
 * "write the script to a file" line, which is the one remedy that cannot work:
 * the file receives the same bytes.
 *
 * @param {*} out failure text (stderr + stdout as the tool saw it)
 * @param {*} cmd the command that produced it
 * @returns {string|null} hint, or null when this is not an unpaired-quote failure
 */
function quoteBalanceHintText(out, cmd) {
  const text = out == null ? "" : String(out);
  const m = /looking for matching `([\s\S])'/.exec(text);
  if (!m) return null;
  const q = m[1];
  const name = _QUOTE_NAMES[q];
  if (!name) return null;
  const trap = q === "'" ? backslashQuoteTrap(cmd) : null;
  if (trap) {
    const at = lineCol(cmd, trap.index) || { line: 1, col: 1 };
    return (
      "unpaired " +
      name +
      " and the cause is measurable: the `\\'` at line " +
      at.line +
      ", column " +
      at.col +
      " sits inside a single-quoted string (`" +
      trap.snippet +
      "`), where bash treats the backslash as a LITERAL character — so that apostrophe ENDED the string and every quote after it flips. " +
      "FIX: close and re-open the string (`'window'\\''s'`) or make the outer string double-quoted and escape the inner \\\"; " +
      "re-sending these same bytes cannot parse, and a file gets the same bytes."
    );
  }
  const scan = typeof cmd === "string" ? scanQuotes(cmd) : null;
  const at = scan && scan.state === q ? lineCol(cmd, scan.openIndex) : null;
  return (
    "bash ran to the end of the command looking for the matching " +
    name +
    " and never found it" +
    (at ? " — the one opened at line " + at.line + ", column " + at.col + " is still open when the command ends" : "") +
    ". That quote is in the command line itself, so pairing it is the fix; " +
    "saving these same bytes to a file is rejected identically (a file does not repair a quote)."
  );
}

module.exports = { scanQuotes, isUnbalanced, backslashQuoteTrap, lineCol, quoteBalanceHintText };
