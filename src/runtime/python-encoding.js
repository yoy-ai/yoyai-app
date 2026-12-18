"use strict";

/**
 * Force an explicit UTF-8 declaration on generated Python scripts.
 *
 * WHY THIS EXISTS
 * ---------------
 * CPython's tokenizer reads a source file in 8192-byte chunks when that file
 * carries no encoding declaration. If a multi-byte UTF-8 character (CJK, emoji,
 * accented Latin ...) happens to straddle that 8192-byte boundary, CPython
 * aborts with:
 *
 *   SyntaxError: Non-UTF-8 code starting with '\xe4' in file <tmp>.py on line N,
 *   but no encoding declared
 *
 * The file is perfectly valid UTF-8 — the crash is purely the tokenizer's chunk
 * boundary landing mid-character. Adding a PEP 263 coding cookie forces the
 * proper decoder path and fixes it for any line length (verified against a
 * single 144 KB line).
 *
 * Every generated script that embeds user/LLM text (documents, diagrams,
 * charts, data files) can hit this, so all of them are funnelled through here.
 */

const UTF8_COOKIE = "# -*- coding: utf-8 -*-";
// PEP 263: a coding declaration must sit in the first two lines of the file.
const CODING_DECL_RE = /coding[:=]\s*[-\w.]+/;

/**
 * Prepend a UTF-8 coding cookie unless the script already declares an encoding.
 * Shebangs must stay on line 1, so the cookie is inserted directly after one.
 * @param {string} script Python source
 * @returns {string} Python source guaranteed to carry a UTF-8 declaration
 */
function withUtf8Cookie(script) {
  if (typeof script !== "string" || script.length === 0) return script;

  const firstTwo = script.split("\n", 2);
  if (firstTwo.some((line) => CODING_DECL_RE.test(line))) return script;

  if (script.startsWith("#!")) {
    const nl = script.indexOf("\n");
    if (nl === -1) return `${script}\n${UTF8_COOKIE}\n`;
    return `${script.slice(0, nl + 1)}${UTF8_COOKIE}\n${script.slice(nl + 1)}`;
  }

  return `${UTF8_COOKIE}\n${script}`;
}

module.exports = { withUtf8Cookie, UTF8_COOKIE };
