/**
 * shell-preflight/cmd-utils.js — command-text utilities.
 * [AME C477] Extracted VERBATIM from shell-preflight.js (single-change split).
 * Behaviour contract: byte-identical outputs, facade re-exports everything.
 */
/** Quote-stripped view of the command for safe pattern detection. */
function _stripQuoted(cmd) {
  return String(cmd).replace(/(['"])(?:\\.|(?!\1).)*\1/g, " ");
}

/**
 * True if any DOUBLE-quoted segment (raw cmd) contains a `$token`.
 * Segment-aware: a closing quote followed by `, $false` does NOT count —
 * only content BETWEEN a pair of double quotes is inspected (escapes honored).
 */
function _dollarInsideDoubleQuotes(cmd) {
  for (const m of String(cmd).matchAll(/"((?:[^"\\\n]|\\.)*)"/g)) {
    if (/\$\w/.test(m[1])) return true;
  }
  return false;
}

/**
 * Detect known-bad shell patterns and return teaching hints.
 * @param {string} cmd raw shell command
 * @returns {string[]} hints (empty array = nothing to say)
 */
/** Resolve the platform for hint selection (explicit opt beats process). */
function _platform(opts) {
  if (opts && typeof opts.platform === "string") return opts.platform;
  try {
    return process.platform;
  } catch (_e) {
    return "linux";
  }
}

module.exports = {
  _stripQuoted,
  _dollarInsideDoubleQuotes,
  _platform,
};
