/**
 * Memory & Skill IPC Handlers
 * Handles: memory-save, memory-load, list-skills, save-skill, delete-skill, execute-skill
 * Dependencies: DATA_DIR, getPath
 */
const path = require("path");
const { getPath } = require("../runtime/paths");
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write");
const { withRmwLockSync } = require("../runtime/util/rmw-lock");
const boundary = require("../runtime/util/boundary-fs");

// Debt lane (d): single owner for the inline IPC fail envelopes (pure substitution, no logging change).
const _ipcFail = (e) => ({ success: false, error: e.message });

function register(ipcMain, deps) {
  const { getDATA_DIR } = deps;

  // IPC-04: sanitize user-supplied file stem — block ../ and stray chars from reaching path.join
  const _safeStem = (s) => {
    if (typeof s !== "string") return "";
    if (s.includes("..") || /[\\\/]/.test(s)) return ""; // path-like input — reject outright
    return s.replace(/[^A-Za-z0-9_\-.]/g, "").slice(0, 64);
  };

  // [beat 2026-11-17] ONE owner for the RMW read-or-bootstrap pattern: a MISSING file
  // is a benign first write, but a CORRUPT one is overwritten by writeJsonAtomicSync one
  // line later — both used to return [] silently, so data loss looked like "no data yet".
  const _corruptWarned = new Set();
  const _readArr = (filePath, label) => {
    try {
      return JSON.parse(boundary.read(filePath, "utf8"));
    } catch (e) {
      if (e.code !== "ENOENT" && !_corruptWarned.has(filePath)) {
        _corruptWarned.add(filePath);
        console.warn(`[memory-skill] ${label}: unreadable ${filePath} (${e.code || e.name}) - overwriting with []`);
      }
      return [];
    }
  };

  // ============================================
  // MEMORY SAVE/LOAD
  // ============================================

  ipcMain.handle("memory-save", async (event, { type, data }) => {
    try {
      const DATA_DIR = typeof getDATA_DIR === "function" ? getDATA_DIR() : deps.DATA_DIR;
      if (!DATA_DIR) return { success: false, error: "No data directory" };
      const stem = _safeStem(type);
      if (!stem) return { success: false, error: "Invalid memory type" };
      const memoryPath = path.join(getPath("longTermKnowledge", DATA_DIR), `${stem}.json`);
      // [C774] read must happen INSIDE the lock — serialises the
      // read→append→write window across instances (lost-update fix).
      withRmwLockSync(memoryPath, () => {
        const existing = _readArr(memoryPath, "memory-save");
        existing.push({ ...data, timestamp: Date.now() });
        writeJsonAtomicSync(memoryPath, existing);
      });
      return { success: true };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  ipcMain.handle("memory-load", async (event, type) => {
    try {
      const DATA_DIR = typeof getDATA_DIR === "function" ? getDATA_DIR() : deps.DATA_DIR;
      if (!DATA_DIR) return { success: false, error: "No data directory" };
      const stem = _safeStem(type);
      if (!stem) return { success: true, data: [] };
      const memoryPath = path.join(getPath("longTermKnowledge", DATA_DIR), `${stem}.json`);
      if (!boundary.exists(memoryPath)) return { success: true, data: [] };
      const data = JSON.parse(boundary.read(memoryPath, "utf8"));
      return { success: true, data };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  // ============================================
  // SKILL MANAGEMENT
  // ============================================
  // [A6 skills-discover-run 2026-12-10] Installed skill packs live in a SECOND registry:
  // <dataRoot>/config/plugin-slots.json (written by skill-installer and by PluginSlotManager).
  // list-skills used to read skills.json alone, so a pack the user had just installed was
  // reported as "no skills". Merge both: skills.json entries first, then installed packs.
  // Read-only. A missing, half-written or corrupt pack registry is skipped, never fatal,
  // so it cannot take the skills.json result down with it.
  const _mergeInstalledPacks = (dataDir, skills) => {
    // skills.json is passed through unvalidated (pinned by C806): a non-array value is
    // returned exactly as read, and installed packs are only merged into a real array.
    if (!Array.isArray(skills)) return skills;
    const merged = skills.slice();
    const seen = new Set(merged.map((s) => s?.name).filter(Boolean));
    try {
      const slotsPath = path.join(getPath("mcpConfig", dataDir), "plugin-slots.json");
      if (!boundary.exists(slotsPath)) return merged;
      const state = JSON.parse(boundary.read(slotsPath, "utf8"));
      const packs = state && typeof state.skills === "object" && state.skills ? state.skills : {};
      for (const entry of Object.values(packs)) {
        if (!entry || typeof entry !== "object") continue;
        if (!entry.name || seen.has(entry.name)) continue;
        seen.add(entry.name);
        merged.push({ ...entry, source: entry.source || "plugin-slots" });
      }
    } catch (e) {
      if (e.code !== "ENOENT" && !_corruptWarned.has("plugin-slots")) {
        _corruptWarned.add("plugin-slots");
        console.warn(
          `[memory-skill] list-skills: unreadable plugin-slots.json (${e.code || e.name}) - listing skills.json only`,
        );
      }
    }
    return merged;
  };

  ipcMain.handle("list-skills", async () => {
    try {
      const DATA_DIR = typeof getDATA_DIR === "function" ? getDATA_DIR() : deps.DATA_DIR;
      if (!DATA_DIR) return { success: true, skills: [] };
      const skillsPath = getPath("skillsJson", DATA_DIR);
      const skills = boundary.exists(skillsPath) ? JSON.parse(boundary.read(skillsPath, "utf8")) : [];
      return { success: true, skills: _mergeInstalledPacks(DATA_DIR, skills) };
    } catch (e) {
      return { success: false, error: e.message, skills: [] };
    }
  });

  ipcMain.handle("save-skill", async (event, { name, description, handler }) => {
    try {
      const DATA_DIR = typeof getDATA_DIR === "function" ? getDATA_DIR() : deps.DATA_DIR;
      if (!DATA_DIR) return { success: false, error: "No data directory" };
      const skillsPath = getPath("skillsJson", DATA_DIR);
      // [C774] upsert under the RMW lock — read inside fn (lost-update fix).
      withRmwLockSync(skillsPath, () => {
        const skills = _readArr(skillsPath, "save-skill");
        const idx = skills.findIndex((s) => s.name === name);
        const skill = { name, description, handler, updatedAt: Date.now() };
        if (idx >= 0) {
          skills[idx] = { ...skills[idx], ...skill };
        } else {
          skill.createdAt = Date.now();
          skills.push(skill);
        }
        writeJsonAtomicSync(skillsPath, skills);
      });
      return { success: true };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  ipcMain.handle("delete-skill", async (event, name) => {
    try {
      const DATA_DIR = typeof getDATA_DIR === "function" ? getDATA_DIR() : deps.DATA_DIR;
      if (!DATA_DIR) return { success: false };
      const skillsPath = getPath("skillsJson", DATA_DIR);
      // [C774] delete under the RMW lock — read inside fn (lost-update fix).
      withRmwLockSync(skillsPath, () => {
        const skills = _readArr(skillsPath, "delete-skill").filter((s) => s.name !== name);
        writeJsonAtomicSync(skillsPath, skills);
      });
      return { success: true };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  ipcMain.handle("execute-skill", async (event, { name, args, toolName }) => {
    try {
      // Delegate to tool executor if available.
      // [row 840, 2026-11-27] deps.toolExecutor is wired as a LAZY GETTER
      // (main.js passes `toolExecutor: () => toolExecutor` because the executor is
      // constructed post-boot; same convention as integration-mcp-handlers.js:257
      // `const toolExecutor = getToolExecutor()`). The old code read `.execTool`
      // off the FUNCTION object itself — a function has no .execTool, so every
      // execute-skill call since ff02b1235c (2026-08-06) fell through to the
      // "not available" envelope. Resolve the getter at CALL time; keep both the
      // getter shape and a direct-object dep working, and keep the fallback.
      const executor = typeof deps.toolExecutor === "function" ? deps.toolExecutor() : deps.toolExecutor;
      if (executor && typeof executor.execTool === "function") {
        return await executor.execTool(name || toolName, args || {});
      }
      return { success: false, error: "Tool executor not available" };
    } catch (e) {
      return _ipcFail(e);
    }
  });
}

module.exports = { register };
