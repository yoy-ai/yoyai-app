"use strict";
/**
 * mkdirSafe — create a directory tree WITHOUT handing the path to Node's
 * recursive mkdir.
 *
 * ── WHY THIS EXISTS (2026-12-09) ────────────────────────────────────────────
 * `fs.mkdirSync(p, { recursive: true })` can loop forever on filesystems
 * where creating an entry fails with EACCES/EPERM while `stat` reports ENOENT
 * (procfs is the one we reproduced; FUSE mounts behave similarly). Node's
 * implementation then walks back up the tree, retries the child, and repeats —
 * a busy loop at ~140% CPU with no JavaScript frame on the stack, so an
 * inspector sees "blocked outside JS" and every timeout looks like a hang.
 *
 * Measured, linux/x64 (node 24.20.0, container):
 *   fs.mkdirSync('/proc/definitely/not/writable/system/logs', { recursive: true })
 *   → never returns (killed at 20s, no exception)
 * The same call throws EACCES immediately on macOS, which is why this never
 * showed up on any developer machine.
 *
 * This helper creates one level at a time. A single-level mkdir that fails
 * simply returns an error, so the loop cannot repeat: the walk is bounded by
 * maxDepth and by the real ancestor that already exists.
 *
 * Every refusal is reported on stderr. A directory that could not be created
 * is a real fact about this machine, and a silent `return false` here would be
 * indistinguishable from "nothing to do" — the exact failure mode this file
 * exists to remove.
 */

const fs = require("fs");
const path = require("path");

const DEFAULT_MAX_DEPTH = 24;

/** Report a refusal once per (site, code) pair — visible, never a flood. */
const _reported = new Set();
function _report(site, target, err) {
  const code = (err && err.code) || (err && err.message) || "EUNKNOWN";
  const key = `${site}:${code}`;
  if (_reported.has(key)) return;
  _reported.add(key);
  console.warn(`[mkdir-safe] ${site} (${code})`, target);
}

/**
 * Create `dir` (and missing parents) one level at a time.
 *
 * @param {string} dir  target directory
 * @param {{ maxDepth?: number, mode?: number, fsImpl?: object }} [opts]
 *        `fsImpl` exists so tests can drive the failure paths deterministically
 *        without touching a real unwritable filesystem.
 * @returns {boolean} true when the directory exists at the end, false otherwise.
 *                    Never throws, never blocks.
 */
function mkdirSafe(dir, opts = {}) {
  const fsImpl = opts.fsImpl || fs;
  const maxDepth = Number.isFinite(opts.maxDepth) ? opts.maxDepth : DEFAULT_MAX_DEPTH;
  if (typeof dir !== "string" || !dir) {
    _report("bad-input", String(dir), null);
    return false;
  }

  const target = path.resolve(dir);

  // Walk up until we reach a directory that already exists (or the root).
  // existsSync returns false on any error — it does not throw — so no catch here.
  const missing = [];
  let cur = target;
  for (;;) {
    if (missing.length > maxDepth) {
      _report("depth-cap", target, { code: `EMAXDEPTH>${maxDepth}` });
      return false;
    }
    if (fsImpl.existsSync(cur)) break;
    missing.unshift(cur);
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }

  // Create top-down; one level per call, so a refusal ends the attempt.
  for (const p of missing) {
    try {
      fsImpl.mkdirSync(p, opts.mode ? { mode: opts.mode } : undefined);
    } catch (e) {
      if (e && e.code === "EEXIST") continue;
      _report("mkdir-refused", p, e);
      // A refusal is only acceptable when the path is already a directory.
      let isDir = false;
      try {
        isDir = fsImpl.statSync(p).isDirectory();
      } catch (e2) {
        _report("stat-after-refusal", p, e2);
      }
      if (!isDir) return false;
    }
  }

  try {
    return fsImpl.statSync(target).isDirectory();
  } catch (e) {
    _report("final-stat", target, e);
    return false;
  }
}

module.exports = { mkdirSafe, DEFAULT_MAX_DEPTH };
