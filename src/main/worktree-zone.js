"use strict";
/**
 * Worktrees belong in the safe zone.
 *
 * The incident: every agent that follows the worktree workflow ("never experiment in the shared tree") creates its scratch
 * tree under /tmp/beatNNNN-* or ~/YOY/worktrees/*. The safe-zone validator only knew the data-dir folders
 * (userWorks/memory/projects/attachments/cache/support), so the agent's own worktree was OUTSIDE the zone and every read
 * or patch of its own files was refused:
 *
 *   [SAFE ZONE] File operation "read_file_chunk" blocked: /tmp/beat1959-r23/src/renderer/js/index-tail.js
 *
 * Measured on David's log alone: 8 + 6 + 5 + 4 denials in one session, and the same pattern on Fay and Eric. The agent
 * then works around the gate with shell heredocs — inventing a second, unguarded write path, which is worse than the gate.
 *
 * The fix is narrow on purpose: a directory is treated as agent scratch ONLY when it is a real git worktree (has a `.git`
 * file or directory at its root) AND it lives under the OS temp dir or a configured worktree root. User documents, Photos,
 * iCloud etc. remain refused because they are neither.
 */
const path = require("path");
const os = require("os");
const fs = require("fs");

const MAX_WALK = 12;

function _isInside(child, parent) {
  const c = path.resolve(child);
  const p = path.resolve(parent);
  return c === p || c.startsWith(p + path.sep);
}

/** Walk up from `p` looking for the worktree root (a `.git` file or directory). */
function findWorktreeRoot(p) {
  let cur = path.resolve(p);
  for (let i = 0; i < MAX_WALK; i++) {
    try {
      const git = path.join(cur, ".git");
      if (fs.existsSync(git)) return cur;
    } catch (_e) {
      /* keep walking — existsSync probe failure on an unwalkable path is expected */
      if (global.YOY_DEBUG) console.warn("[WorktreeZone] .git probe failed at", cur, (_e && _e.message) || _e);
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

function configuredRoots(extra = []) {
  const roots = [];
  const fromEnv = String(process.env.YOY_WORKTREE_ROOTS || "")
    .split(path.delimiter)
    .map((s) => s.trim())
    .filter(Boolean);
  roots.push(...fromEnv, ...extra);
  // Our own convention, documented in the fleet instructions.
  roots.push(path.join(os.homedir(), "YOY", "worktrees"));
  return roots;
}

/**
 * @param {string} filePath candidate path
 * @param {{extraRoots?: string[], tmpDir?: string}} [opts]
 * @returns {{allowed: boolean, root?: string, reason?: string}}
 */
function isAgentWorktree(filePath, opts = {}) {
  if (!filePath) return { allowed: false, reason: "empty path" };
  const tmp = opts.tmpDir || os.tmpdir();
  const root = findWorktreeRoot(filePath);
  if (!root) return { allowed: false, reason: "not a git worktree" };

  if (_isInside(root, tmp) || _isInside(filePath, tmp)) {
    return { allowed: true, root, reason: "git worktree under tmp" };
  }
  for (const extra of configuredRoots(opts.extraRoots)) {
    if (_isInside(root, extra)) return { allowed: true, root, reason: "git worktree under configured root" };
  }
  return { allowed: false, reason: "worktree outside tmp and configured roots" };
}

module.exports = { isAgentWorktree, findWorktreeRoot };
