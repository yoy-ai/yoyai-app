"use strict";

/**
 * Single owner for filesystem access on path segments we did not author.
 *
 * WHY THIS EXISTS: src/ipc/memory-import-handlers.js had 29 fs.* call sites that
 * each did `path.join(someDir, rendererSuppliedName)` and handed the result
 * straight to the filesystem. `path.join` does NOT neutralise "..", so a renderer
 * payload of `../../../../Library/...` could READ (tag-conversation,
 * search-memories) or WRITE (save-knowledge, tag-conversation) outside the
 * memory/knowledge/warm roots. Lint reported that as 29 separate warnings; the
 * traversal hole was ONE shared cause, so it belongs behind ONE owner.
 *
 * Contract: the caller names the directory it is allowed to touch; every path it
 * then passes is resolved relative to that directory and refused if it escapes.
 * Escapes throw PathEscapeError — silently clamping would write to the wrong file.
 */

const fs = require("node:fs");
const path = require("node:path");

class PathEscapeError extends Error {
  constructor(base, candidate, resolved) {
    super(`path escapes scoped root: ${JSON.stringify(String(candidate))} -> ${resolved} (root ${base})`);
    this.name = "PathEscapeError";
    this.code = "PATH_ESCAPE";
    this.root = base;
    this.candidate = String(candidate);
    this.resolved = resolved;
  }
}

/**
 * Resolve `candidate` under `root`; throw if the result lands outside `root`.
 * Absolute candidates are accepted only when they are already inside `root`.
 */
function resolveInside(root, candidate) {
  const base = path.resolve(String(root));
  const target = path.resolve(base, String(candidate === undefined || candidate === null ? "" : candidate));
  const rel = path.relative(base, target);
  const escapes = rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
  if (escapes) throw new PathEscapeError(base, candidate, target);
  return target;
}

// The only place in this module that talks to fs. Every argument here has already
// passed resolveInside(), so no literal path can exist at this layer — containment
// is enforced by resolveInside(), not by the callers.
const RAW = {
  exists: (p) => fs.existsSync(p),
  mkdirp: (p) => fs.mkdirSync(p, { recursive: true }),
  readFile: (p, enc) => fs.readFileSync(p, enc),
  readdir: (p) => fs.readdirSync(p),
  unlink: (p) => fs.unlinkSync(p),
  rmTree: (p) => fs.rmSync(p, { recursive: true, force: true }),
  stat: (p) => fs.statSync(p),
};

/**
 * Bind a root directory. All returned helpers accept paths RELATIVE to it and
 * refuse anything that resolves outside it.
 */
function scopedFs(root) {
  const base = path.resolve(String(root));
  const at = (p) => resolveInside(base, p);

  return {
    root: base,
    resolve: at,
    exists: (p) => RAW.exists(at(p)),
    /** Create the directory (and parents) if missing; returns the resolved path. */
    ensureDir: (p = ".") => {
      const target = at(p);
      if (!RAW.exists(target)) RAW.mkdirp(target);
      return target;
    },
    /** Read as utf8 text. Throws — callers own their degraded-mode logging. */
    readText: (p, encoding = "utf8") => RAW.readFile(at(p), encoding),
    /** Entry names in a directory, optionally filtered by suffix. */
    list: (p = ".", suffix) => {
      const names = RAW.readdir(at(p));
      return suffix ? names.filter((n) => n.endsWith(suffix)) : names;
    },
    unlink: (p) => RAW.unlink(at(p)),
    /** Recursive delete of a subtree inside the root; escapes throw. */
    removeTree: (p) => RAW.rmTree(at(p)),
    isDirectory: (p) => RAW.stat(at(p)).isDirectory(),
  };
}

module.exports = { scopedFs, resolveInside, PathEscapeError };
