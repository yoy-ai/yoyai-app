"use strict";
/**
 * files-memory-fs.js — the single filesystem boundary for the files+memory tool family.
 *
 * WHY THIS EXISTS: src/tool-handlers/executor-files-memory-family.js called `fs.*` directly at
 * 24 sites, which produced 26 `security/detect-non-literal-fs-filename` warnings — 96% of the
 * file's entire lint output. The rule fires on ANY non-literal filename, so it could not tell
 * the internally-derived paths (`getPath("memories")`, `path.join(projectsDir, name)`) apart
 * from the ones an AGENT supplies at call time. 26 identical warnings is indistinguishable from
 * zero: nobody reads them, so a call site that really did hand an uncontained agent string to
 * the filesystem had no chance of ever being noticed. Consolidating the boundary is what makes
 * the remaining question ("who contains this path?") answerable in one place.
 *
 * This module is deliberately boring — a pass-through, with no policy:
 *   · the primitive names are identical to the `fs` ones on purpose, so the 24 call sites in the
 *     pinned Band A arm bodies stay BYTE-IDENTICAL to the r105 splice snapshot (pin 19d22fd2).
 *     That is why the pin did not need re-anchoring for this change.
 *   · error behaviour is unchanged: ENOENT et al. propagate exactly as before, because the
 *     calling arms own their degraded-mode logging and must keep it.
 *   · the lint suppression lives HERE, once per primitive, instead of 24 times at call sites
 *     (same shape as the merged src/ipc/workspace-fs.js boundary, PR #3102).
 *
 * Trust model — read before adding a call site:
 *   · paths built from getPath()/DATA_DIR/PROJECTS_DIR are internally derived.
 *   · tool ARGS are agent-supplied by design in this family: `list_directory` is specified to
 *     list an arbitrary directory the agent names, and `file_save_smart` writes the absolute
 *     path it is given (see the p3-205 absolute-path contract). Containment therefore CANNOT
 *     live in this module without changing those documented tool semantics.
 *   · where a root IS bounded (memory / knowledge store, args.key -> `${key}.json`), the owner
 *     of that question is src/security/safe-path.js — not this file. This module only makes the
 *     fs traffic auditable so that follow-up can see all of it at once.
 */

const boundary = require("../runtime/util/boundary-fs");

const SUPPRESS_REASON =
  "files-memory-fs is the audited fs boundary for the files+memory tool family; path provenance is documented per call site (getPath/DATA_DIR derived, or a tool arg the tool's contract explicitly accepts)";

// ── 2026-11-18 fs-trio fold: the fs.*Sync wrapper bodies were byte-identical
//  across kb-fs / source-file-fs / files-memory-fs (dup_name families); the
//  sole owner is now boundary-fs's sync-alias surface. This facade remains the
//  audited boundary + trust-model doc for the files+memory family, but its sync
//  surface is a re-export, not a copy. Call sites unchanged (same names);
//  the pinned Band A arm bodies in executor-files-memory-family.js are untouched.
module.exports = {
  SUPPRESS_REASON,
  existsSync: boundary.existsSync,
  readdirSync: boundary.readdirSync,
  readFileSync: boundary.readFileSync,
  mkdirSync: boundary.mkdirSync,
  writeFileSync: boundary.writeFileSync,
  statSync: boundary.statSync,
};
