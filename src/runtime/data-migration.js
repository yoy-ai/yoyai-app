/**
 * YOY Data Directory Migration
 *
 * When the app was renamed from "yoyai" → "YOY AI", Electron created a new
 * userData folder. Some modules continued writing to the old "yoyai" path,
 * creating a split-brain situation where data was spread across two directories.
 *
 * This utility runs at startup (once, idempotent) and migrates orphaned data
 * from the old directory to the current DATA_DIR.
 *
 * STRATEGY: Copy-if-missing only — never overwrite newer files in DATA_DIR.
 * The old directory is NOT deleted (user can verify before cleanup).
 *
 * OLD DIRECTORIES (checked in order):
 *   Mac:     ~/Library/Application Support/yoyai
 *   Windows: %APPDATA%/yoyai
 *   Linux:   ~/.config/yoyai  |  ~/.yoyai
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const logger = require('./logger.js');
const { getDataDir } = require("./paths");

// ── Files/dirs to migrate (copy-if-missing only) ─────────────────────────────
const MIGRATE_ENTRIES = [
  "file-manager.json",
  "task-planner.json",
  "routine-agent.json",
  "software-control.json",
  "user_memories",
  "tasks",
  "agent-traces",
  "knowledge",
  "cases",
  "generated-harnesses",
  "skills",
  "prompts",
  "billing",
  "user_works",
];

/**
 * Returns the list of legacy data directories to check for orphaned data.
 */
function getLegacyDirs() {
  const dirs = [];
  if (process.platform === "darwin") {
    dirs.push(path.join(os.homedir(), "Library", "Application Support", "yoyai"));
    dirs.push(path.join(os.homedir(), ".yoyai"));
  } else if (process.platform === "win32") {
    if (process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, "yoyai"));
    dirs.push(path.join(os.homedir(), "AppData", "Roaming", "yoyai"));
  } else {
    dirs.push(path.join(os.homedir(), ".config", "yoyai"));
    dirs.push(path.join(os.homedir(), ".yoyai"));
  }
  return dirs.filter((d, i, arr) => arr.indexOf(d) === i); // dedupe
}

/**
 * Recursively copy src → dst, skipping files that already exist in dst.
 */
function copyIfMissing(src, dst) {
  if (!fs.existsSync(src)) return 0;
  const stat = fs.statSync(src);
  if (stat.isFile()) {
    if (!fs.existsSync(dst)) {
      try {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
        return 1;
      } catch (e) {
        // [RUNTIM-17 F2] Windows file-lock (EBUSY/EPERM) or unreadable source —
        // skip this file, keep migrating the rest (idempotent: retried next boot).
        logger.debug("[DataMigration] Skip " + path.basename(src) + ": " + (e.code || e.message));
        return 0;
      }
    }
    return 0;
  }
  if (stat.isDirectory()) {
    let count = 0;
    const entries = fs.readdirSync(src, { withFileTypes: true });
    for (const e of entries) {
      count += copyIfMissing(path.join(src, e.name), path.join(dst, e.name));
    }
    return count;
  }
  return 0;
}

/**
 * Run migration. Call once at app startup from main.js.
 * Idempotent — safe to call on every boot, no-op if already migrated.
 *
 * @param {string} [targetDir] — override current DATA_DIR (testing only)
 * @returns {{ migrated: number, sources: string[] }}
 */
function runMigration(targetDir) {
  const target = targetDir || getDataDir();
  const legacy = getLegacyDirs();
  const sources = legacy.filter((d) => fs.existsSync(d) && d !== target);

  if (!sources.length) return { migrated: 0, sources: [] };

  let totalMigrated = 0;
  for (const src of sources) {
    let count = 0;
    for (const entry of MIGRATE_ENTRIES) {
      count += copyIfMissing(path.join(src, entry), path.join(target, entry));
    }
    if (count > 0) {
      logger.debug(`[DataMigration] ✅ Migrated ${count} item(s) from "${path.basename(src)}" → "YOY AI"`);
      totalMigrated += count;
    }
  }

  if (totalMigrated === 0) {
    logger.debug("[DataMigration] ✅ No migration needed — data directories in sync");
  }

  return { migrated: totalMigrated, sources };
}

module.exports = { runMigration };
