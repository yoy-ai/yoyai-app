/**
 * brand-userdata-migration.js — one-shot userData rescue for the YOYAI / YOY AI AGENT -> YOY AI rename.
 * ─────────────────────────────────────────────────────────────────────────────────────
 * WHY THIS EXISTS (data-loss prevention, not cosmetics)
 *   Electron derives the default userData folder from `app.setName()`:
 *     macOS   ~/Library/Application Support/<name>
 *     Windows %APPDATA%/<name>            (standard build overrides to C:\YOY anyway)
 *   The brand rename changes <name> from "YOYAI" / "YOY AI AGENT" to "YOY AI".
 *   Left unhandled, every existing install would boot into an EMPTY data root —
 *   the user's memory, topics, settings and API keys would appear to vanish
 *   (they would still be on disk, just orphaned under the old folder).
 *
 * CONTRACT
 *   - Runs BEFORE app.whenReady(), i.e. before anything reads or writes userData.
 *   - Legacy dir exists + new dir absent  -> rename once (cheap, atomic on one volume).
 *   - Rename fails (locked / permissions) -> KEEP USING the legacy folder via
 *     app.setPath('userData', legacy). An old folder is always better than an empty one.
 *   - New dir already exists              -> do nothing (already migrated, or fresh install).
 *   - HQ builds pass their own explicit dataRoot; caller skips us entirely.
 *   - NEVER throws: a migration bug must not be able to break boot.
 *
 * Extracted out of main.js on purpose — main.js is under a byte-ratchet
 * (r126/r131) and must stay small.
 */

const LEGACY_NAMES = ["YOYAI", "YOY AI AGENT"];
const CANONICAL_NAME = "YOY AI";

function migrateLegacyUserDataDir(app, opts = {}) {
  // [2026-11-09] Null-opts guard (boot-smoke P1-5): main.js:137 passes HQ_CONFIG
  // through verbatim; in minimal harness environments (boot-smoke) that value is
  // null, and `null` bypasses the default-param, so `opts.platform` threw at
  // module scope — violating this module's own "NEVER throws" contract and
  // blocking every pre-push hook on main. Normalize here; semantics unchanged.
  if (opts === null || opts === undefined) opts = {};
  const platform = opts.platform || process.platform;
  if (platform !== "darwin") return { migrated: false, reason: "not-darwin" };

  let fs, path, os;
  try {
    fs = require("fs");
    path = require("path");
    os = require("os");
  } catch (_) {
    return { migrated: false, reason: "no-fs" };
  }

  const baseDir = opts.supportDir || path.join(os.homedir(), "Library", "Application Support");
  const nextDir = path.join(baseDir, CANONICAL_NAME);

  for (const legacyName of LEGACY_NAMES) {
    const legacyDir = path.join(baseDir, legacyName);
    try {
      if (!fs.existsSync(legacyDir)) continue;
      if (!fs.existsSync(nextDir)) {
        try {
          fs.renameSync(legacyDir, nextDir);
        } catch (_) {
          /* locked or cross-volume — fall through to the legacy fallback below */
        }
      }
      if (fs.existsSync(nextDir)) return { migrated: true, dir: nextDir };
      // Rename impossible: keep the user's real data rather than a brand-new empty root.
      app.setPath("userData", legacyDir);
      return { migrated: false, reason: "renamed-blocked-kept-legacy", dir: legacyDir };
    } catch (_) {
      return { migrated: false, reason: "error" };
    }
  }
  return { migrated: false, reason: "no-legacy" };
}

module.exports = migrateLegacyUserDataDir;
module.exports.migrateLegacyUserDataDir = migrateLegacyUserDataDir;
module.exports.LEGACY_NAMES = LEGACY_NAMES;
module.exports.CANONICAL_NAME = CANONICAL_NAME;
