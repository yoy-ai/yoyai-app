/**
 * Single owner for the "pull the shell-preflight hint out of a result" harness.
 *
 * `hintsFor` was copy-pasted across 8 p3-* hint tests. Five carried a
 * byte-identical body (md5 ae54f70637a9c0ea62f75badae65d823):
 *   p3-42, p3-79, p3-100, p3-133, p3-153
 * they are collapsed here. The other three are NOT copies and are left alone,
 * because each asserts a different slice of the same string:
 *   p3-43  also strips `[DNA recall]` pointer segments before asserting
 *   p3-96  returns the whole result text (no marker slicing)
 *   p3-99  slices by the incoming error prefix
 * Folding those in would have needed an options flag per caller — duplication
 * with a parameter, so they stay.
 *
 * Behaviour is byte-for-byte what the five copies did: same marker, same
 * `error || output` preference, same "" when no hint was attached, so the
 * `assert.doesNotMatch(hint, /…/)` absence assertions keep their meaning.
 */
const path = require("node:path");

// src/tests/helpers/ → ../../ = src/ (two hops: this dir sits one level above unit/)
const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { attachShellHints } = require(SRC);

const MAC = { platform: "darwin" };

const MARKER = "💡 shell preflight: ";

function hintsFor(error, command, opts = MAC) {
  const out = attachShellHints({ success: false, error }, command, opts);
  const text = out.error || out.output || "";
  const i = text.indexOf(MARKER);
  return i === -1 ? "" : text.slice(i + MARKER.length);
}

module.exports = { MAC, MARKER, SRC, hintsFor };
