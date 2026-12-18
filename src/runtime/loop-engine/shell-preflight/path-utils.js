/**
 * shell-preflight/path-utils.js — path normalisation helpers.
 * [AME C477] Extracted VERBATIM from shell-preflight.js (single-change split).
 * Behaviour contract: byte-identical outputs, facade re-exports everything.
 */
/** `/private/tmp/a` and `/tmp/a` are the same folder on macOS. */
function _normPath(p) {
  const s = String(p || "").replace(/\/+$/, "");
  return s.startsWith("/private/") ? s.slice(8) : s;
}

/** The project root the agent cd'd into (node_modules lives there). */
function _projectRootFromCmd(cmd) {
  const m = /\b(?:cd|pushd)\s+(?:"([^"]+)"|'([^']+)'|(\/[^\s;&|]+))/.exec(String(cmd || ""));
  if (!m) return null;
  const p = m[1] || m[2] || m[3];
  return p && p.startsWith("/") ? p : null;
}

module.exports = {
  _normPath,
  _projectRootFromCmd,
};
