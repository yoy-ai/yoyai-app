/**
 * func-body.js — single owner for the "slice a top-level function by brace
 * matching" helper used by source-pin tests.
 *
 * Why (debt beat, 2026-11-14): w66-advanced-tab-await-safety.test.js and
 * w67-renderer-await-safety-final.test.js each hand-copied the SAME 15-line
 * brace matcher. Two copies of a parser is two chances to drift — if one copy
 * ever learns to skip braces inside strings/template literals and the other
 * does not, the two PIN SUITES start asserting different things about the same
 * renderer source, and a red test stops meaning "the code changed".
 *
 * The matcher is intentionally dumb and identical to both originals:
 * find `function <name>(`, walk forward from the first `{`, count depth, return
 * the slice when depth returns to 0. It throws (never returns "") on a miss, so
 * a renamed target fails loudly instead of silently pinning an empty string.
 *
 * Scope: tests-only. No production line is touched by owning this helper.
 */

/**
 * Slice a top-level function body by name using brace matching.
 * @param {string} src full file source
 * @param {string} name bare function name (no parentheses)
 * @returns {string} the slice from `function <name>(` through its closing brace
 */
function funcBody(src, name) {
  const start = src.indexOf("function " + name + "(");
  if (start === -1) throw new Error("function " + name + " not found");
  const open = src.indexOf("{", start);
  let depth = 0;
  for (let j = open; j < src.length; j++) {
    if (src[j] === "{") depth++;
    else if (src[j] === "}") {
      depth--;
      if (depth === 0) return src.slice(start, j + 1);
    }
  }
  throw new Error("unbalanced braces in " + name);
}

module.exports = { funcBody };
