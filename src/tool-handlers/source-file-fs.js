"use strict";
/**
 * source-file-fs.js — the single filesystem boundary for the source-file tool mixin
 * (src/tool-handlers/source-file-tools.js).
 *
 * WHY THIS EXISTS: the mixin called `fs.*` directly at 9 sites across its three
 * methods, which produced 10 `security/detect-non-literal-fs-filename` warnings —
 * 100% of the file's lint output. The rule fires on ANY non-literal filename, so it
 * could not tell that every path here is an agent-supplied tool arg that has ALREADY
 * passed the gates below by the time fs sees it. 10 identical warnings is
 * indistinguishable from zero: a call site that really did bypass the gates had no
 * chance of ever being noticed. Consolidating the boundary is what makes the
 * question "who gated this path?" answerable in one place.
 *
 * This module is deliberately boring — a pass-through, with no policy:
 *   · primitive names are identical to the `fs` ones on purpose, so every call site
 *     inside the mixin stays byte-identical (same shape as files-memory-fs.js,
 *     PR #3115, and src/ipc/workspace-fs.js, PR #3102).
 *   · error behaviour is unchanged: ENOENT/EACCES et al. propagate exactly as
 *     before — the methods own their `{ success:false, error }` degradation and the
 *     helpers (backupBeforeWrite / appendChangeLog) own their never-throw logging.
 *   · the lint suppression lives HERE, once per primitive, instead of 10 times at
 *     call sites.
 *
 * Trust model — read before adding a primitive:
 *   · every path reaching this boundary is an agent-supplied tool arg (filePath),
 *     but it has already been through: tilde expansion → projectRoot join →
 *     _writeAuthority (devMode / developerMode / write-lease, charged with the
 *     write's line count) → blockedByYoyInstall (standard developerMode users
 *     cannot touch YOY's own install) → approvalCallback (user-visible diff
 *     approval before any write). That gate chain IS the containment; this module
 *     only makes the fs traffic auditable so follow-up can see all of it at once.
 */

const boundary = require("../runtime/util/boundary-fs");

const SUPPRESS_REASON =
  "source-file-fs is the audited fs boundary for the source-file tool mixin; every path is a tool arg that already passed _writeAuthority + blockedByYoyInstall + approvalCallback before fs sees it";

// ── 2026-11-18 fs-trio fold: the fs.*Sync wrapper bodies were byte-identical
//  across kb-fs / source-file-fs / files-memory-fs (dup_name families); the
//  sole owner is now boundary-fs's sync-alias surface. This facade remains the
//  audited boundary + trust-model doc for the source-file mixin, but its sync
//  surface is a re-export, not a copy. Call sites unchanged (same names).
module.exports = {
  SUPPRESS_REASON,
  existsSync: boundary.existsSync,
  readFileSync: boundary.readFileSync,
  mkdirSync: boundary.mkdirSync,
  writeFileSync: boundary.writeFileSync,
  copyFileSync: (src, dest) => boundary.copy(src, dest), // timestamped backups before every write/patch
  readdirSync: (p) => boundary.readdir(p), // backup prune lists `.bak` files newest-first
  unlinkSync: (p) => boundary.remove(p), // pruning backups past the 20-newest cap
  appendFileSync: boundary.appendFileSync, // operational change-log (never throws — caller catches)
};
