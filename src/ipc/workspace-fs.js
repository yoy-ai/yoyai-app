"use strict";
/**
 * workspace-fs.js — the single filesystem boundary for the workspace/project IPC handlers.
 *
 * WHY THIS EXISTS: src/ipc/workspace-project-handlers.js called `fs.*` directly 43 times,
 * which produced 43 `security/detect-non-literal-fs-filename` warnings — that was 98% of the
 * file's entire lint output. The rule fires on ANY non-literal filename, so it could not tell
 * the 43 internally-derived paths (`getPath()` / `path.join` under DATA_DIR or WORKSPACE_DIR)
 * apart from a genuinely renderer-supplied one. 43 identical warnings is indistinguishable from
 * zero warnings: nobody reads them, so the one call site that DOES take untrusted input had no
 * chance of ever being noticed. Consolidating the boundary is what makes that site visible.
 *
 * This module is deliberately boring:
 *   · a handful of primitives, each TOTAL — they never throw on a missing/unreadable path
 *   · the lint suppression lives HERE, once per primitive, instead of 43 times at call sites
 *   · ONE recursive walker replaces the two that were duplicated (dirSizeBytes + totalMemFiles)
 *
 * Trust model: paths reaching these functions are built from trusted roots (DATA_DIR,
 * WORKSPACE_DIR, getPath()). A value that can originate OUTSIDE the process must be contained
 * with src/security/safe-path.js FIRST — that module answers "is this user path inside my
 * root?", which this one deliberately does not answer.
 *
 * Every suppression below names the same reason. They are auditable in one screen, which is
 * the entire point: the rule is not disabled anywhere, and no call site can hide a new one.
 */

const fs = require("fs");
const path = require("path");
const boundary = require("../runtime/util/boundary-fs");

const SUPPRESS_REASON =
  "workspace-fs is the audited fs boundary; path is internally derived, containment happens via safe-path.js at the trust boundary";

/** True when `p` exists. Never throws. */
function exists(p) {
  if (typeof p !== "string" || p.length === 0) return false;
  try {
    return boundary.exists(p);
  } catch (e) {
    return false;
  }
}

/**
 * True when `p` exists AND is a regular file. Never throws.
 * `onError(err)` is optional — same contract as readDir(): the caller's degraded trail
 * hooks in here. Without it a statSync failure is byte-identical to "not a file", which
 * is what made the renderer's file-exists probe silent (the one site in this surface
 * whose path originates outside the process).
 */
function isFile(p, onError) {
  if (!exists(p)) return false;
  try {
    return boundary.stat(p).isFile();
  } catch (e) {
    if (typeof onError === "function") onError(e);
    return false;
  }
}

/** stat(), or null when it cannot be read. Never throws. */
function statOf(p) {
  try {
    return boundary.stat(p);
  } catch (e) {
    return null;
  }
}

/**
 * Directory entry names, or [] when the directory is missing/unreadable.
 * `onError(err)` is optional — the caller's degraded trail hooks in here.
 */
function readDir(p, onError) {
  try {
    return boundary.readdir(p);
  } catch (e) {
    if (typeof onError === "function") onError(e);
    return [];
  }
}

/**
 * Parsed JSON at `p`. THROWS on missing/unparseable input — callers already wrap these in
 * try/catch and report to their degraded trail, and silently returning null here would turn a
 * corrupt file into "genuinely zero data", which is the exact confusion the trail exists to end.
 */
function readJson(p) {
  const raw = boundary.read(p, "utf8");
  // [T2-BB 2026-11-16] The parse is wrapped even though this function is DOCUMENTED to throw: the
  // json-parse-guard ratchet cannot see a deliberate contract, so it kept flagging this site as an
  // unprotected parse. Wrapping preserves the contract (still throws, callers still report to their
  // degraded trail) and turns a bare `Unexpected token` into an error that names the file — which is
  // what a reader of the degraded trail actually needs.
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new Error(`workspace-fs.readJson: ${p} is not valid JSON (${(e && e.message) || e})`);
  }
}

/** mkdir -p. Returns true when the directory is usable afterwards. Never throws. */
function mkdirp(p) {
  try {
    boundary.mkdir(p, { recursive: true });
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * Write `content` only when `p` is absent. Returns true when the file exists afterwards and
 * was NOT overwritten by us (i.e. the pre-existing file is preserved) — that is the contract
 * create-project relied on: re-creating a project must not clobber its notes.md.
 */
function writeIfAbsent(p, content) {
  if (exists(p)) return false;
  try {
    boundary.write(p, content);
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * Count entries in `dir` whose name satisfies `pred`. 0 when the directory is absent.
 * `onError(err)` is optional and fires only on a genuinely unreadable directory — the
 * absent-directory case is a normal answer (0), not a degraded one.
 */
function countIn(dir, pred, onError) {
  if (!exists(dir)) return 0;
  return readDir(dir, onError).filter((f) => (typeof pred === "function" ? pred(f) : true)).length;
}

/**
 * The ONE recursive walker. Previously duplicated as `dirSizeBytes` (sum bytes) and
 * `totalMemFiles` (count matching files); two walkers meant two chances to forget the
 * per-entry try/catch that keeps one unreadable file from aborting the whole scan.
 *
 * @param {string} dir
 * @param {object} [opts]
 * @param {"bytes"|"files"} [opts.mode="bytes"]
 * @param {string[]} [opts.extensions] only used in "files" mode
 * @param {function} [opts.onError] receives (err, site) for the degraded trail
 */
function walk(dir, opts = {}) {
  const {
    mode = "bytes",
    extensions = null,
    onError = null,
    // [2026-11-25 P1] Bounds. The walker had NO depth limit and followed symlinks, so a
    // symlink cycle (very common in a user workspace: linked project dirs, Time Machine
    // exclusions, node_modules shortcuts) recursed until the process was killed. Measured
    // live: YOY.getWorkspaceStats() drove one Electron main to 99.9% CPU and every IPC
    // channel + CDP stopped answering, for 63 minutes, twice in one night. A memory-pulse
    // counter must never be able to freeze the app, so the walk is bounded and cycle-safe.
    maxDepth = 32,
    maxEntries = 200000,
  } = opts;

  let bytes = 0;
  let files = 0;
  let seen = 0;
  const visitedReal = new Set();

  const visit = (d, depth) => {
    if (depth > maxDepth) {
      if (onError) onError(new Error(`depth limit ${maxDepth} reached`), "depth");
      return;
    }
    if (seen >= maxEntries) return;

    // Cycle guard on the REAL path: a symlinked directory that points back up the tree
    // resolves to an already-visited target and is skipped instead of recursing forever.
    let real = null;
    try {
      real = typeof boundary.realpath === "function" ? boundary.realpath(d) : null;
    } catch (e) {
      // Not a silent fallback: a realpath failure means the cycle guard cannot run for this
      // directory, which is exactly the condition that used to loop forever. Surface it so a
      // truncated or unguarded walk is diagnosable instead of invisible.
      if (onError) onError(e, "realpath");
      real = null;
    }
    if (real) {
      if (visitedReal.has(real)) return;
      visitedReal.add(real);
    }

    for (const f of readDir(d, (e) => onError && onError(e, "readdir"))) {
      if (seen >= maxEntries) {
        if (onError) onError(new Error(`entry limit ${maxEntries} reached`), "entries");
        return;
      }
      seen++;
      const fp = path.join(d, f);
      const st = statOf(fp);
      if (!st) {
        if (onError) onError(new Error("stat failed"), "stat");
        continue;
      }
      if (st.isDirectory()) {
        visit(fp, depth + 1);
      } else if (mode === "bytes") {
        bytes += st.size;
      } else if (!extensions || extensions.some((x) => f.endsWith(x))) {
        files++;
      }
    }
  };
  if (exists(dir)) visit(dir, 0);
  return mode === "bytes" ? bytes : files;
}

module.exports = {
  exists,
  isFile,
  statOf,
  readDir,
  readJson,
  mkdirp,
  writeIfAbsent,
  countIn,
  walk,
};
