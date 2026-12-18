/**
 * Single owner for the `fail` / `hints` pair that was copied into the p3
 * shell-preflight suites.
 *
 * Measured on 2026-11-14 (debt queue, p3-173 row): `fail` existed in 7 test
 * files with ONE distinct body (md5 1bc7151b…) and `hints` in 5 more with ONE
 * distinct body (md5 bd76af91…). Two further suites (p3-124, p3-149) pinned the
 * Mac opts instead of taking an `opts` argument — they never pass a third
 * argument, so the shared default reproduces them exactly.
 *
 * A shell_exec failure body is always `<tail>\n[cmd] Command failed: <cmd>`;
 * every suite fed that body back through shellPreflightHints. Keeping the pair
 * here means the p3 suites can no longer drift apart on how a fleet row is
 * replayed.
 */
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { shellPreflightHints } = require(SRC);

const MAC = { platform: "darwin" };

function fail(cmd, tail) {
  return `${tail}\n[cmd] Command failed: ${cmd}`;
}

function hints(cmd, tail, opts = MAC) {
  return shellPreflightHints(cmd, opts, fail(cmd, tail));
}

module.exports = { MAC, fail, hints };
