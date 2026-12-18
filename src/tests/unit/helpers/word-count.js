/**
 * word-count.js — single owner for the `wordCount(text, name)` counter used by
 * the connect split-lineage guards (r90 / r91 / r92 / r101 / r107).
 *
 * WHY AN OWNER (debt row 115, tests/unit dup batch): the same four-line regex
 * counter was hand-spelled five times across the connect family. A duplicated
 * counting rule is a duplicated OPINION about what a "word" is — five places
 * that can quietly disagree about the boundary semantics and green the wrong
 * pin. One owner = one definition.
 *
 * Boundary semantics (unchanged, verbatim from the hand copies):
 *   `(?<![\w$.])NAME(?![\w$])` — a bare identifier occurrence:
 *   · preceded by anything except an identifier char, `.` (property access) or
 *     `$` — so `foo.bar` and `x$bar` do NOT count as `bar`;
 *   · not followed by an identifier char or `$` — so `barBaz` / `bar$` do not
 *     count as `bar`.
 */

/**
 * Count bare-identifier occurrences of `name` in `text`.
 * @param {string} text source text to scan
 * @param {string} name identifier to count
 * @returns {number} number of bare identifier occurrences
 */
export function wordCount(text, name) {
  const re = new RegExp("(?<![\\w$.])" + name + "(?![\\w$])", "g");
  const m = text.match(re);
  return m ? m.length : 0;
}
