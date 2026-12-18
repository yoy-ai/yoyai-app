const logger = require("../runtime/logger.js");
// [AME C209] Boot workspace functions — extracted verbatim from main.js
// (Data Root Migration + YOY Workspace Folder Init). Factory DI (C190
// function-ref idiom): main.js wires live accessors. Substitutions:
// HQ_CONFIG→ctx.getHqConfig(), DATA_DIR→ctx.getDataDir(),
// ./runtime/paths→../runtime/paths (module moved into src/main/).
module.exports = function createBootWorkspace(ctx) {
  // [C209 post-review fix 2026-10-22] extracted verbatim WITHOUT its imports —
  // path/fs were used but never required (the 10th missing-import of the AME
  // era). Detonation: Windows non-HQ first boot (%APPDATA%→C:\YOY migration).
  const path = require("path");
  const fs = require("fs");
  function migrateAppDataIfNeeded() {
    if (ctx.getHqConfig() || process.platform !== "win32") return;
    const oldRoot = path.join(require("os").homedir(), "AppData", "Roaming", "yoyai");
    const newRoot = "C:\\YOY";
    const flagFile = path.join(newRoot, ".migrated-from-appdata");

    if (fs.existsSync(flagFile)) return; // already migrated — skip (C209 self-catch: condition was inverted in draft)

    if (!fs.existsSync(oldRoot)) {
      try {
        fs.mkdirSync(newRoot, { recursive: true });
      } catch (e) {
        // expected-path degrade — C:\YOY could not be created (locked volume / policy-denied
        // write). Non-fatal: first boot continues, there is simply no legacy data to migrate.
        console.error("[Migration] ⚠️ Could not create new data root (non-fatal):", newRoot, e.message);
      }
      try {
        fs.writeFileSync(flagFile, new Date().toISOString());
      } catch (e) {
        // expected-path degrade — flag write failed, so the migration check will re-run next
        // boot. Surface it: silent retry loops are exactly what this sweep exists to kill.
        console.error("[Migration] ⚠️ Could not write migration flag (non-fatal):", flagFile, e.message);
      }
      return;
    }

    logger.debug("[Migration] Moving data from %APPDATA%\\yoyai → C:\\YOY ...");
    try {
      const copyRecursive = (src, dest) => {
        if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true });
        for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
          const srcPath = path.join(src, entry.name);
          const destPath = path.join(dest, entry.name);
          if (entry.isDirectory()) copyRecursive(srcPath, destPath);
          else if (!fs.existsSync(destPath)) fs.copyFileSync(srcPath, destPath);
        }
      };
      copyRecursive(oldRoot, newRoot);
      fs.writeFileSync(flagFile, new Date().toISOString());
      logger.debug("[Migration] ✅ Data migration complete. Legacy folder preserved at:", oldRoot);
    } catch (e) {
      console.error("[Migration] ⚠️ Migration error (non-fatal):", e.message);
    }
  }

  function initWorkspace() {
    try {
      const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
      // ── Canonical DATA_DIR structure (3-zone: system/ profile/ workspace/) ──
      // These are the paths actually read by MemorySystem, context.js, MemoryKeeper.
      // MUST match getPath() in paths.js exactly.
      const { getPath: _igp } = require("../runtime/paths");
      const D = ctx.getDataDir();
      const canonicalDirs = [
        _igp("memories", D), // profile/memories/
        _igp("dailyMemory", D), // profile/memories/daily/
        path.join(_igp("memories", D), "identity"), // profile/memories/identity/
        _igp("longTermKnowledge", D), // profile/memories/knowledge/
        _igp("memoryContext", D), // profile/memory-context/
        path.join(_igp("memoryContext", D), "projects"), // profile/memory-context/projects/
        _igp("attachments", D), // workspace/attachments/
        _igp("generated", D), // workspace/generated/
        _igp("projects", D), // workspace/projects/
        _igp("inbox", D), // workspace/inbox/
      ];
      for (const dir of canonicalDirs) {
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      }
      // Create today's daily note if missing (canonical path)
      const dailyPath = path.join(_igp("dailyMemory", D), `${today}.md`);
      if (!fs.existsSync(dailyPath)) {
        fs.writeFileSync(dailyPath, `# ${today}\n\n`);
      }
      logger.debug("[Workspace] Canonical dirs initialized under:", D);
    } catch (e) {
      console.log("[Workspace] Init warning:", e.message);
    }
  }

  return { migrateAppDataIfNeeded, initWorkspace };
};
