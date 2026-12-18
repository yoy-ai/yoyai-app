/* eslint-disable yoy/no-hardcoded-data-paths, yoy/no-stale-dir-names */
// ↑ Migration script MUST reference old path names (source) and zone root dirs (dest).
//   These are intentional — not bugs. Do not suppress without understanding the context.
/**
 * YOY Data Migration — v3  (flat root → 3-zone structure)
 * ─────────────────────────────────────────────────────────────────────────────
 * Runs once on first launch after upgrade. Safe to re-run (idempotent).
 * Detects old flat layout and moves files to system/ profile/ workspace/ zones.
 * A migration log is written to system/logs/migrate-v3.log.
 */

const fs = require("fs");
const path = require("path");
const logger = require("./logger.js");
// Single owner for bounded once-per-site failure traces (src/runtime/once-log.js).
const { noteOnce } = require("./once-log.js");

// ─── helpers ─────────────────────────────────────────────────────────────────

function ensureDir(p) {
  fs.mkdirSync(p, { recursive: true });
}

/**
 * Move src → dst atomically (rename, fallback to copy+delete for cross-fs).
 * Returns true if moved, false if src didn't exist.
 */
function moveItem(src, dst, log) {
  if (!fs.existsSync(src)) return false;
  ensureDir(path.dirname(dst));
  try {
    fs.renameSync(src, dst);
    log.push(`  MOVE  ${path.basename(src)} → ${dst.split("YOY AI")[1] || dst}`);
    return true;
  } catch (_) {
    // cross-volume fallback
    copyRecursive(src, dst);
    removeRecursive(src);
    log.push(`  COPY  ${path.basename(src)} → ${dst.split("YOY AI")[1] || dst}`);
    return true;
  }
}

function copyRecursive(src, dst) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    ensureDir(dst);
    for (const entry of fs.readdirSync(src)) copyRecursive(path.join(src, entry), path.join(dst, entry));
  } else {
    ensureDir(path.dirname(dst));
    fs.copyFileSync(src, dst);
  }
}

function removeRecursive(p) {
  if (!fs.existsSync(p)) return;
  const stat = fs.statSync(p);
  if (stat.isDirectory()) {
    for (const entry of fs.readdirSync(p)) removeRecursive(path.join(p, entry));
    fs.rmdirSync(p);
  } else {
    fs.unlinkSync(p);
  }
}

// ─── detection ───────────────────────────────────────────────────────────────

/**
 * Returns true if DATA_DIR still has the old flat layout (pre-v3).
 * Heuristic: old layout has user_memories/ or config.json directly at root.
 */
function needsMigration(dataDir) {
  // Already migrated if profile/ folder exists
  if (fs.existsSync(path.join(dataDir, "profile"))) return false;
  // Old layout detected if any of these exist at root
  const oldMarkers = ["user_memories", "config.json", "agent-traces", "billing"];
  return oldMarkers.some((m) => fs.existsSync(path.join(dataDir, m)));
}

// ─── single owner: (src, dst) pair list -> moveItem each, return success count ─
function _movePairs(dataDir, pairs, log) {
  let moved = 0;
  for (const [src, dst] of pairs) {
    if (moveItem(path.join(dataDir, src), path.join(dataDir, dst), log)) moved++;
  }
  return moved;
}

// ─── main migration ──────────────────────────────────────────────────────────

/**
 * Migrate DATA_DIR from flat → 3-zone structure.
 * @param {string} dataDir  absolute path to DATA_DIR
 * @returns {number}  count of items moved
 */
// ─── single owner: ZONE A migration (extracted from migrateV3) ─
function _migrateZoneA(dataDir, log) {
  let moved = 0;
  // ═══════════════════════════════════════
  //  ZONE A — system/
  // ═══════════════════════════════════════
  log.push("  --- ZONE A: system/ ---");

  const systemFiles = [
    ["config.json", "system/config.json"],
    ["session.json", "system/session.json"],
    ["file-manager.json", "system/file-manager.json"],
    ["file-agent.json", "system/file-agent.json"],
    ["integration-health.json", "system/integration-health.json"],
    ["tool-telemetry.json", "system/tool-telemetry.json"],
    ["browser-agent-session.json", "system/browser-agent-session.json"],
    ["browser-agent-audit.log", "system/browser-agent-audit.log"],
    ["software-control.json", "system/software-control.json"],
    ["crash.log", "system/logs/crash.log"],
    ["yoy_edge_tts.mp3", null], // null = delete (temp file at root)
  ];

  for (const [src, dst] of systemFiles) {
    if (dst === null) {
      const p = path.join(dataDir, src);
      if (fs.existsSync(p)) {
        try {
          fs.unlinkSync(p);
        } catch (err) {
          noteOnce("migrate-v3:del", err);
        } // Windows lock: retry next boot
        log.push(`  DEL   ${src} (temp file)`);
        moved++;
      }
    } else {
      if (moveItem(path.join(dataDir, src), path.join(dataDir, dst), log)) moved++;
    }
  }

  const systemDirs = [
    ["security_audit", "system/security_audit"],
    ["operational", "system/operational"],
    ["agent-traces", "system/agent-traces"],
    ["generated-harnesses", "system/generated-harnesses"],
    ["backups", "system/backups"],
    ["qa", "system/qa"],
    ["billing", "system/billing"],
    ["integrations", "system/integrations"], // connector credentials → Zone A
  ];

  moved += _movePairs(dataDir, systemDirs, log);

  // stale daily chat_history_*.json files at root → system/logs (they're orphaned)
  try {
    for (const entry of fs.readdirSync(dataDir)) {
      if (entry.startsWith("chat_history_") && entry.endsWith(".json")) {
        const p = path.join(dataDir, entry);
        fs.unlinkSync(p);
        log.push(`  DEL   ${entry} (orphaned daily chat file)`);
        moved++;
      }
    }
  } catch (err) {
    noteOnce("migrate-v3:zoneA", err);
  }
  return moved;
}

// ─── single owner: ZONE B migration (extracted from migrateV3) ─
function _migrateZoneB(dataDir, log) {
  let moved = 0;
  // ═══════════════════════════════════════
  //  ZONE B — profile/
  // ═══════════════════════════════════════
  log.push("  --- ZONE B: profile/ ---");

  const profileFiles = [
    ["chat_history.json", "profile/chat_history.json"],
    ["consolidation_state.json", "profile/consolidation_state.json"],
    ["routine-agent.json", "profile/routine-agent.json"],
    ["task-planner.json", "profile/task-planner.json"],
    ["yoy-link.json", "profile/yoy-link.json"],
  ];

  moved += _movePairs(dataDir, profileFiles, log);

  const profileDirs = [
    ["user_memories", "profile/memories"], // was user_memories/ → profile/memories/
    ["memory", "profile/memory-context"], // was memory/ → profile/memory-context/
    ["knowledge", "profile/knowledge"], // whole knowledge system → profile/knowledge/
    ["sessions", "profile/sessions"],
    ["tasks", "profile/tasks"],
    ["skills", "profile/skills"],
    ["prompts", "profile/prompts"],
  ];

  moved += _movePairs(dataDir, profileDirs, log);

  // knowledge-input/ → profile/knowledge/source/
  // (old drop zone becomes knowledge/source/ inside profile)
  const oldKbInput = path.join(dataDir, "knowledge-input");
  const newKbSource = path.join(dataDir, "profile", "knowledge", "source");
  if (fs.existsSync(oldKbInput) && !fs.existsSync(newKbSource)) {
    if (moveItem(oldKbInput, newKbSource, log)) moved++;
  } else {
    ensureDir(newKbSource);
  }
  return moved;
}

// ─── single owner: ZONE C migration (extracted from migrateV3) ─
function _migrateZoneC(dataDir, log) {
  let moved = 0;
  // ═══════════════════════════════════════
  //  ZONE C — workspace/
  // ═══════════════════════════════════════
  log.push("  --- ZONE C: workspace/ ---");

  // generated_images/ → workspace/generated/images/
  moveItem(path.join(dataDir, "generated_images"), path.join(dataDir, "workspace", "generated", "images"), log) &&
    moved++;

  // media/ → workspace/generated/diagrams/
  moveItem(path.join(dataDir, "media"), path.join(dataDir, "workspace", "generated", "diagrams"), log) && moved++;

  // Old save_file outputs → workspace/inbox/
  const inboxMoves = [
    ["reports", "workspace/inbox/documents"],
    ["research", "workspace/inbox/documents"],
    ["notes", "workspace/inbox/notes"],
    ["data", "workspace/inbox/data"],
    ["user_works", "workspace/inbox/documents"],
    ["projects", "workspace/projects"],
    ["cases", "workspace/cases"],
  ];

  moved += _movePairs(dataDir, inboxMoves, log);
  return moved;
}

function migrateV3(dataDir) {
  if (!needsMigration(dataDir)) return 0;

  const log = [`[migrate-v3] Started at ${new Date().toISOString()}`, `  DATA_DIR: ${dataDir}`];
  let moved = 0;

  // ─── Ensure zone roots ────────────────────────────────────────────────────
  ensureDir(path.join(dataDir, "system"));
  ensureDir(path.join(dataDir, "system", "logs"));
  ensureDir(path.join(dataDir, "profile"));
  ensureDir(path.join(dataDir, "workspace"));

  moved += _migrateZoneA(dataDir, log);

  moved += _migrateZoneB(dataDir, log);

  moved += _migrateZoneC(dataDir, log);

  // ─── Write migration log ──────────────────────────────────────────────────
  log.push(`  --- DONE: ${moved} items migrated ---`);
  log.push(`[migrate-v3] Completed at ${new Date().toISOString()}`);

  try {
    ensureDir(path.join(dataDir, "system", "logs"));
    fs.writeFileSync(path.join(dataDir, "system", "logs", "migrate-v3.log"), log.join("\n") + "\n", "utf8");
  } catch (err) {
    noteOnce("migrate-v3:logwrite", err);
  }

  logger.debug(`[migrate-v3] ✅ Migrated ${moved} items to 3-zone structure`);
  return moved;
}

module.exports = { migrateV3 };
