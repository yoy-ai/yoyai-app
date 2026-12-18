// dci-index-migrate.js — AME u266 seam-1: migrateV1toV2 lifted byte-verbatim from dci-index.js (zone L652-816, sha1 0b910137) [ame 2026-11-03]
// Factory form: DCI_DIRS + ensureDirs injected by host to avoid circular require.
// [2026-11-16 fay debt-t2xx] migrateV1toV2 monolith (cognitive-complexity 43) split into
// per-zone owners _migrateKnowledge/_migrateIdentity/_migrateWakeup/_migrateSoul/_migrateCapsules/
// _migrateMemoryMd/_migrateDailyLogs + single _readIfExists read owner (was 8 dup existsSync+readFileSync sites).
// Behaviour preserved: V1 files never deleted; every zone failure recorded in result.errors, never thrown.

const fs = require("fs");
const path = require("path");
const { writeFileAtomicSync } = require("../util/atomic-write");

function createMigrateV1toV2({ DCI_DIRS, ensureDirs }) {
// ── Migration: V1 → V2 ─────────────────────────────────────────────────────────
/**
 * One-time migration: reads V1 memory files and creates V2 DCI files.
 * V1 files are NEVER deleted — they remain as backup.
 */

// Single owner for the "file exists → read utf-8" shape (was duplicated 8x inline).
function _readIfExists(p) {
  if (!fs.existsSync(p)) return null;
  try {
    return fs.readFileSync(p, "utf-8");
  } catch (e) {
    return { __error: e.message };
  }
}

function _err(result, tag, e) {
  result.errors.push(tag + ": " + e.message);
}

// 1. Migrate KNOWLEDGE.md → long-term/lessons.md
function _migrateKnowledge(dataDir, result) {
  const kb = _readIfExists(path.join(dataDir, "KNOWLEDGE.md")); // eslint-disable-line yoy/no-hardcoded-data-paths
  if (kb === null) return;
  try {
    if (kb && kb.__error) throw new Error(kb.__error);
    const dest = path.join(DCI_DIRS.longTerm, "lessons.md");
    writeFileAtomicSync(dest, "# Lessons Learned (migrated from V1)\n\n" + kb); /* atomic [ame port 2026-11-01] */
    // [Legacy Cleanup] Graph extraction removed
    result.migrated++;
  } catch (e) {
    _err(result, "KNOWLEDGE.md", e);
  }
}

// 2. Migrate identity/core.json → long-term/user-profile.md
function _migrateIdentity(dataDir, result) {
  const raw = _readIfExists(path.join(dataDir, "memories", "identity", "core.json")); // eslint-disable-line yoy/no-hardcoded-data-paths
  if (raw === null) return;
  try {
    const identity = JSON.parse(raw);
    const profile = [
      "# User Profile",
      "",
      "Name: " + (identity.name || "Unknown"),
      "Timezone: " + (identity.timezone || "Unknown"),
      "Location: " + (identity.location || "Unknown"),
      "Language: " + (identity.language || "en"),
      "",
      "## Raw Identity JSON",
      "```json",
      raw,
      "```",
    ].join("\n");
    writeFileAtomicSync(path.join(DCI_DIRS.longTerm, "user-profile.md"), profile); /* atomic [ame port 2026-11-01] */
    // [RUNTIM-06] graph entity creation removed with graph system (was: null-call residue that threw on every identity migration)
    result.migrated++;
  } catch (e) {
    _err(result, "identity", e);
  }
}

// 3. Migrate WARRIOR_WAKEUP.md → projects/WARRIOR_WAKEUP/context.md
function _migrateWakeup(dataDir, result) {
  const wakeup = _readIfExists(path.join(dataDir, "projects", "WARRIOR_WAKEUP.md")); // eslint-disable-line yoy/no-hardcoded-data-paths
  if (wakeup === null) return;
  try {
    const dest = path.join(DCI_DIRS.projects, "WARRIOR_WAKEUP");
    fs.mkdirSync(dest, { recursive: true });
    writeFileAtomicSync(path.join(dest, "context.md"), wakeup); /* atomic [ame port 2026-11-01] */
    result.migrated++;
  } catch (e) {
    _err(result, "WARRIOR_WAKEUP", e);
  }
}

// 4. Migrate SOUL.md → long-term/soul.md
function _migrateSoul(dataDir, result) {
  const soul = _readIfExists(path.join(dataDir, "SOUL.md")); // eslint-disable-line yoy/no-hardcoded-data-paths
  if (soul === null) return;
  try {
    writeFileAtomicSync(path.join(DCI_DIRS.longTerm, "soul.md"), soul); /* atomic [ame port 2026-11-01] */
    result.migrated++;
  } catch (e) {
    _err(result, "SOUL.md", e);
  }
}

// 5. Migrate capsules.json -> long-term/capsules.md
// CRITICAL: This preserves all learned preferences, facts, corrections, and habits.
// Without this, Brian loses everything it learned about the user when V2 is activated.
function _migrateCapsules(dataDir, result) {
  const raw = _readIfExists(path.join(dataDir, "memories", "identity", "capsules.json")); // eslint-disable-line yoy/no-hardcoded-data-paths
  if (raw === null) return;
  try {
    const capsules = JSON.parse(raw);
    if (!Array.isArray(capsules) || capsules.length === 0) return;
    const lines = ["# Learned Preferences, Facts & Lessons (migrated from V1 capsules)", ""];
    for (const cap of capsules) {
      const conf = (cap.confidence || 0).toFixed(2);
      const type = cap.type || "unknown";
      const text = cap.text || cap.content || "";
      const tags = (cap.tags || []).join(", ");
      lines.push("## " + type + " (confidence: " + conf + ")");
      lines.push("");
      lines.push(text);
      if (tags) lines.push("Tags: " + tags);
      lines.push("");
      // [Legacy Cleanup] graph-entity creation removed — was a null() call that
      // aborted the whole capsule migration when confidence >= 0.8
    }
    const dest = path.join(DCI_DIRS.longTerm, "capsules.md");
    writeFileAtomicSync(dest, lines.join("\n")); /* atomic [ame port 2026-11-01] */
    result.migrated++;
  } catch (e) {
    _err(result, "capsules", e);
  }
}

// 6. Migrate MEMORY.md (long-term knowledge) -> long-term/memory.md
// Primary path memories/longterm/MEMORY.md, fallback alternate path dataDir/MEMORY.md.
function _migrateMemoryMd(dataDir, result) {
  const primary = path.join(dataDir, "memories", "longterm", "MEMORY.md"); // eslint-disable-line yoy/no-hardcoded-data-paths
  const altPath = path.join(dataDir, "MEMORY.md"); // eslint-disable-line yoy/no-hardcoded-data-paths
  const sourcePath = fs.existsSync(primary) ? primary : altPath;
  const content = _readIfExists(sourcePath);
  if (content === null) return;
  try {
    if (content && content.__error) throw new Error(content.__error);
    const dest = path.join(DCI_DIRS.longTerm, "memory.md");
    writeFileAtomicSync(dest, "# Long-Term Memory (migrated from V1)\n\n" + content); /* atomic [ame port 2026-11-01] */
    // [Legacy Cleanup] Graph extraction removed
    result.migrated++;
  } catch (e) {
    _err(result, "MEMORY.md", e);
  }
}

// 7. Migrate daily logs -> daily-log/
function _migrateDailyLogs(dataDir, result) {
  const dailyDir = path.join(dataDir, "memories", "daily"); // eslint-disable-line yoy/no-hardcoded-data-paths
  if (!fs.existsSync(dailyDir)) return;
  try {
    const dailyFiles = fs.readdirSync(dailyDir).filter((f) => f.endsWith(".md"));
    for (const df of dailyFiles) {
      const src2 = path.join(dailyDir, df);
      const dest = path.join(DCI_DIRS.dailyLog, df);
      if (!fs.existsSync(dest)) {
        fs.copyFileSync(src2, dest);
        result.migrated++;
      }
    }
  } catch (e) {
    _err(result, "daily logs", e);
  }
}

function migrateV1toV2(dataDir) {
  const result = { migrated: 0, errors: [] };

  // Zone ownership: ensureDirs failure is the only cross-zone abort (was the big
  // try/catch spanning zones 1-4; each zone now owns its own errors — the inner
  // handlers already caught everything, so the outer catch only ever saw this).
  try {
    ensureDirs();
  } catch (e) {
    result.errors.push("Migration failed: " + e.message);
  }

  _migrateKnowledge(dataDir, result);
  _migrateIdentity(dataDir, result);
  _migrateWakeup(dataDir, result);
  _migrateSoul(dataDir, result);
  _migrateCapsules(dataDir, result);
  _migrateMemoryMd(dataDir, result);
  _migrateDailyLogs(dataDir, result);

  return result;
}
  return migrateV1toV2;
}

module.exports = { createMigrateV1toV2 };
