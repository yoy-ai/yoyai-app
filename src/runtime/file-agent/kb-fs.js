"use strict";
/**
 * kb-fs.js — the single filesystem boundary for the file-agent knowledge base.
 *
 * WHY THIS EXISTS: src/runtime/file-agent/knowledge-base.js called `fs.*` directly at
 * 17 sites, which produced 17 `security/detect-non-literal-fs-filename` warnings —
 * 94% of the file's lint output. The rule fires on ANY non-literal filename, so it
 * cannot tell the internally-derived paths apart from agent-supplied ones. 17
 * identical warnings is indistinguishable from zero: nobody reads them, so a call
 * site that really did hand an uncontained string to the filesystem had no chance
 * of ever being noticed. Consolidating the boundary is what makes the remaining
 * question ("who contains this path?") answerable in one place.
 *
 * This module is deliberately boring — a pass-through, with no policy:
 *   · the primitive names are identical to the `fs` ones on purpose, so the call
 *     sites in knowledge-base.js stay BYTE-IDENTICAL (only the require line and
 *     its comment change). Error behaviour is unchanged: ENOENT et al. propagate
 *     exactly as before, because the caller owns its degraded-mode logging and
 *     must keep it.
 *   · the lint suppression lives HERE, once per primitive, instead of 17 times at
 *     call sites (same shape as the merged src/tool-handlers/files-memory-fs.js
 *     boundary, PR #3115, and src/ipc/workspace-fs.js, PR #3102).
 *
 * Trust model — read before adding a call site:
 *   · every path the KB passes here is INTERNALLY DERIVED, none agent-supplied:
 *     _indexPath/_filesDir/_activityLogPath come from getPath("knowledge", dataDir)
 *     + path.join of a fileId the KB itself minted; _contentHash/_statSafe probe
 *     the ingestion source path already stored in a record; the existsSync probe
 *     in _sourceGone() is READ-ONLY on the same stored path. An agent can only
 *     reach these fs calls through the KB's own record pipeline, not by naming
 *     a path.
 */

const boundary = require("../util/boundary-fs");

const SUPPRESS_REASON =
  'kb-fs is the audited fs boundary for the file-agent knowledge base; every path passed here is internally derived (getPath("knowledge", dataDir) joins or KB-minted fileIds), never agent-supplied';

// ── 2026-11-18 fs-trio fold: the fs.*Sync wrapper bodies were byte-identical
//  across kb-fs / source-file-fs / files-memory-fs (dup_name families); the
//  sole owner is now boundary-fs's sync-alias surface. This facade remains the
//  audited boundary + trust-model doc for the file-agent KB, but its sync
//  surface is a re-export, not a copy. Call sites unchanged (same names).
module.exports = {
  SUPPRESS_REASON,
  existsSync: boundary.existsSync,
  mkdirSync: boundary.mkdirSync,
  readFileSync: boundary.readFileSync,
  statSync: boundary.statSync,
  unlinkSync: (p) => boundary.remove(p),
  // Promises surface — same primitive names, so `kbFs.promises.writeFile(...)`
  // call sites in knowledge-base.js stay byte-identical.
  promises: {
    /** Write a file as given (the KB always passes "utf8"). */
    writeFile(p, data, encoding) {
      return boundary.promises.writeFile(p, data, encoding);
    },
  },
};
