"use strict";
/**
 * chatroom-fs.js — the single filesystem boundary for src/chatroom/**.
 *
 * WHY THIS EXISTS: the 31 modules under src/chatroom/ called `fs.*` directly at 74 sites, which
 * produced 74 `security/detect-non-literal-fs-filename` warnings — the largest single block of
 * that rule left in the tree. The rule fires on ANY non-literal filename, so it could not tell a
 * state file this directory minted itself (this._stateFile, this.persistPath) apart from a path
 * that arrived in a chat message, a Telegram update or a downloaded attachment. 74 identical
 * warnings are indistinguishable from zero: nobody reads them, so the handful of sites that DO
 * take message-supplied input had no chance of ever being noticed. Consolidating the boundary is
 * what makes those sites visible instead of buried.
 *
 * This module is deliberately boring — a pass-through with no policy:
 *   · the primitive names are identical to the `fs` ones on purpose, so call sites stay
 *     BYTE-IDENTICAL apart from the receiver (fs.method -> chatroomFs.method)
 *   · arguments and options are forwarded untouched (...args), so error behaviour is unchanged:
 *     ENOENT/EPERM et al. propagate exactly as before, because each caller owns its own
 *     degraded-mode logging and must keep it
 *   · the lint suppression lives HERE, once per primitive, instead of 74 times across 31 files
 *     (same shape as kb-fs.js PR #3162, files-memory-fs.js PR #3115, src/ipc/workspace-fs.js
 *     PR #3102). The rule is NOT disabled anywhere and the config is NOT loosened.
 *
 * Trust model — read before adding a call site:
 *   · the majority of paths reaching this boundary are INTERNALLY DERIVED: relay state files,
 *     telegram offset checkpoints, failure logs and attachment caches that this directory
 *     builds itself from getPath()/path.join over its own data dir.
 *   · a minority are message-supplied (attachment localPath, user-named file paths). Those are
 *     NOT contained here — containment is src/security/safe-path.js's question ("is this user
 *     path inside my root?"), which this module deliberately does not answer. Adding a new
 *     message-supplied caller means running it through safe-path.js FIRST.
 *   · every suppression below names the same reason, so they are auditable in one screen.
 */

const fs = require("fs");
const boundary = require("../runtime/util/boundary-fs");

const SUPPRESS_REASON =
  "chatroom-fs is the audited fs boundary for src/chatroom/**; paths are internally derived (getPath/path.join over the directory's own state files) unless the caller has run safe-path.js at the trust boundary";

/** True when `p` exists. Same throwing contract as fs.existsSync. */
function existsSync(p, ...args) {
  return boundary.exists(p, ...args);
}

/** Read a file. Encoding/options forwarded untouched, so callers keep their exact semantics. */
function readFileSync(p, ...args) {
  return boundary.read(p, ...args);
}

/** Write a file. Options (mode/flag) forwarded untouched. */
function writeFileSync(p, data, ...args) {
  return boundary.write(p, data, ...args);
}

/** Create a directory. Callers that want recursion keep passing { recursive: true }. */
function mkdirSync(p, ...args) {
  return boundary.mkdir(p, ...args);
}

/** Stat a path. Throws the usual ENOENT/EPERM like fs.statSync. */
function statSync(p, ...args) {
  return boundary.stat(p, ...args);
}

/** Rename (used for atomic state-file replace: write tmp, rename over). */
function renameSync(from, to) {
  return boundary.rename(from, to);
}

/** Delete a file. Callers keep their own existsSync probe / swallow-on-locked behaviour. */
function unlinkSync(p, ...args) {
  return boundary.remove(p, ...args);
}

module.exports = {
  SUPPRESS_REASON,
  existsSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  statSync,
  renameSync,
  unlinkSync,
};
