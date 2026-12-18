/**
 * Backup, Restore & Routine Agent IPC Handlers
 * Extracted from main.js — Wave 3 monolith refactor
 *
 * PHASE 1 FIX: Now backs up DCI memory system (dci-memory/ + dci-corpus/)
 * in addition to legacy MEMORY_DIR. Restore also handles DCI data.
 */
const path = require("path");
const os = require("os");
const { dialog } = require("electron");
const profileExport = require("../runtime/profile-export");
const logger = require("../runtime/logger.js");
const boundary = require("../runtime/util/boundary-fs");


// [debt lane d] single owner for the 8 identical IPC failure envelopes (pure substitution, no logging change)
const _ipcFail = (e) => ({ success: false, error: e.message });
let _autoBackupTimer = null;

function _getDCIBase() {
  // [Wave 2 Legacy Cleanup] Single source of truth: resolve via dci-index.js.
  // Legacy shared path (~/YOY/workspace/dci-memory) removed — empty since the
  // 8/11 migration; all agents have canonical data.
  try {
    const dci = require("../runtime/sdk/dci-index.js");
    if (dci.DCI_DIRS && dci.DCI_DIRS.facts) return path.dirname(dci.DCI_DIRS.facts);
  } catch { /* expected — dci-index not resolvable in this context (early boot / unit tests); best-effort probe, fall through to electron userData */ }
  try {
    const { app } = require("electron");
    if (app?.getPath) {
      const ud = app.getPath("userData");
      if (ud && ud !== "." && ud !== "Electron") {
        return path.join(ud, "profile", "memories", "dci");
      }
    }
  } catch { /* expected — electron app path unavailable outside Electron runtime; non-fatal, fall through to canonical homedir default */ }
  return path.join(os.homedir(), "Library", "Application Support", "YOY AI", "profile", "memories", "dci");
}

function _copyDirRecursive(src, dest) {
  // [2026-11-15 lint debt] security/detect-non-literal-fs-filename cannot see path
  // provenance. Every fs path in this module is either (a) an app-owned main-process
  // dependency (CONFIG_FILE / MEMORY_DIR / DCI_DIRS / getPath) or (b) an Electron
  // saveDialog/openDialog user-picked backup root — never a renderer-supplied string.
  // Each suppressed line below documents its own provenance. Containment (safe-path.js
  // #3092) is deliberately NOT applied: a backup root is user-chosen and may live on an
  // external disk, so confining it to DATA_DIR would break backups, not harden them.
  if (!boundary.exists(src)) return;
  boundary.mkdir(dest, { recursive: true });
  for (const f of boundary.readdir(src)) {
    const srcPath = path.join(src, f);
    const destPath = path.join(dest, f);
    if (boundary.stat(srcPath).isDirectory()) {
      _copyDirRecursive(srcPath, destPath);
    } else {
      boundary.copy(srcPath, destPath);
    }
  }
}

function registerBackupHandlers(ipcMain, deps) {
  const { mainWindow, CONFIG_FILE, MEMORY_DIR, DATA_DIR,
    getDATA_DIR, getPath, loadConfig, saveConfig, routineAgent } = deps;

  // Lazy DATA_DIR resolution (module loads before app.whenReady sets DATA_DIR)
  const _lazyDataDir = () => (typeof getDATA_DIR === 'function' ? getDATA_DIR() : DATA_DIR);

  // ── Create backup ─────────────────────────────────────────────────────────
  ipcMain.handle("create-backup", async (_evt, opts = {}) => {
    try {
      const result = await dialog.showSaveDialog(mainWindow, {
        title: opts.includeWorks ? "Export Memory + Saved Works" : "Export Memory",
        defaultPath: `YOY-backup-${new Date().toISOString().replace(/[:.]/g, "-")}`,
        buttonLabel: "Export",
      });

      if (result.canceled || !result.filePath) {
        return { success: false, error: "No location selected" };
      }

      const backupFolder = result.filePath;
      boundary.mkdir(backupFolder, { recursive: true });

      // 1. Config
      if (boundary.exists(CONFIG_FILE)) {
        boundary.copy(CONFIG_FILE, path.join(backupFolder, "config.json"));
      }

      // 2. Legacy memory dir
      if (boundary.exists(MEMORY_DIR)) {
        _copyDirRecursive(MEMORY_DIR, path.join(backupFolder, "memory"));
      }

      // 3. DCI memory system (THE FIX — this was missing entirely)
      const dciBase = _getDCIBase();
      if (boundary.exists(dciBase)) {
        _copyDirRecursive(dciBase, path.join(backupFolder, "dci-memory"));
      }

      // 3b. [Wave 2 Fix] Daily logs — sibling dir of dci/ (dci-index DCI_DIRS.dailyLog).
      // Was NOT backed up: DavidParker has 97 daily-log files that a "full backup"
      // silently skipped. Also include long-term/ (emotional-state.md, relationship.md)
      // which lives INSIDE dci/ already — daily/ does not.
      const dailyDir = (() => {
        try {
          const dci = require("../runtime/sdk/dci-index.js");
          return dci.DCI_DIRS?.dailyLog || null;
        } catch (_) { return null; }
      })();
      if (dailyDir && boundary.exists(dailyDir)) {
        _copyDirRecursive(dailyDir, path.join(backupFolder, "daily-logs"));
      }

      // 4. DCI corpus (if exists) — per-agent canonical
      const dciCorpus = (() => {
        const base = _getDCIBase();
        return path.join(base, "..", "dci-corpus");
      })();
      if (boundary.exists(dciCorpus)) {
        _copyDirRecursive(dciCorpus, path.join(backupFolder, "dci-corpus"));
      }

      // 5. [2026-12-07 Charles — triage: backup-what-is-actually-included] CHAT HISTORY and SCHEDULED
      // TASKS were never copied: a user could "back up", restore later, and lose every conversation while
      // the UI called it a backup (measured: topics/ 7.9MB + profile/tasks/scheduled.json outside the set).
      // Both are copied now, under their own folders so old backups still restore.
      const topicsDir = getPath("topics", _lazyDataDir());
      if (topicsDir && boundary.exists(topicsDir)) {
        _copyDirRecursive(topicsDir, path.join(backupFolder, "topics"));
      }
      const tasksDir = getPath("tasks", _lazyDataDir());
      if (tasksDir && boundary.exists(tasksDir)) {
        _copyDirRecursive(tasksDir, path.join(backupFolder, "tasks"));
      }

      // 6. Optional: saved works
      if (opts.includeWorks) {
        const worksDir = getPath("projects", _lazyDataDir());
        if (worksDir && boundary.exists(worksDir)) {
          _copyDirRecursive(worksDir, path.join(backupFolder, "works"));
        }
      }

      // Update last backup time
      const config = loadConfig();
      config.lastBackup = new Date().toISOString();
      saveConfig(config);

      return {
        success: true,
        backupPath: backupFolder,
        timestamp: new Date().toISOString(),
        includeWorks: !!opts.includeWorks,
      };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  // ── Restore backup ────────────────────────────────────────────────────────
  ipcMain.handle("restore-backup", async (_evt, opts = {}) => {
    try {
      const result = await dialog.showOpenDialog(mainWindow, {
        title: "Import Memory Backup",
        properties: ["openDirectory"],
        buttonLabel: "Import",
      });

      if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
        return { success: false, error: "No folder selected" };
      }

      const backupFolder = result.filePaths[0];

      // 1. Config
      const configFile = path.join(backupFolder, "config.json");
      if (boundary.exists(configFile)) {
        boundary.copy(configFile, CONFIG_FILE);
      }

      // 2. Legacy memory
      const memoryFolder = path.join(backupFolder, "memory");
      if (boundary.exists(memoryFolder)) {
        _copyDirRecursive(memoryFolder, MEMORY_DIR);
      }

      // 3. DCI memory (THE FIX)
      const dciBackup = path.join(backupFolder, "dci-memory");
      const dciBase = _getDCIBase();
      if (boundary.exists(dciBackup)) {
        _copyDirRecursive(dciBackup, dciBase);
      }

      // 3b. [Wave 2 Fix] Restore daily logs (sibling dir — see create-backup 3b)
      const dailyBackup = path.join(backupFolder, "daily-logs");
      const dailyDest = (() => {
        try {
          const dci = require("../runtime/sdk/dci-index.js");
          return dci.DCI_DIRS?.dailyLog || null;
        } catch (_) { return null; }
      })();
      if (boundary.exists(dailyBackup) && dailyDest) {
        _copyDirRecursive(dailyBackup, dailyDest);
      }

      // 4. DCI corpus
      const dciCorpusBackup = path.join(backupFolder, "dci-corpus");
      const dciCorpusDest = (() => {
        const base = _getDCIBase();
        return path.join(base, "..", "dci-corpus");
      })();
      if (boundary.exists(dciCorpusBackup)) {
        _copyDirRecursive(dciCorpusBackup, dciCorpusDest);
      }

      // 5. [2026-12-07 Charles] Chat history + scheduled tasks. A restore must NEVER destroy what the
      // user wrote since the backup: when the live topics/ already has content, the restored copy lands
      // in topics-restored-<timestamp>/ (and the result says so) instead of overwriting. An empty/missing
      // topics/ is restored in place. Tasks are small and additive-safe: restored only when absent.
      const topicsBackup = path.join(backupFolder, "topics");
      const topicsDest = getPath("topics", _lazyDataDir());
      let topicsRestoredTo = null;
      if (boundary.exists(topicsBackup) && topicsDest) {
        const hasLive = boundary.exists(topicsDest) && require("fs").readdirSync(topicsDest).some((f) => !f.startsWith("."));
        const dest = hasLive ? topicsDest + "-restored-" + new Date().toISOString().replace(/[:.]/g, "-") : topicsDest;
        _copyDirRecursive(topicsBackup, dest);
        topicsRestoredTo = dest;
      }
      const tasksBackup = path.join(backupFolder, "tasks");
      const tasksDest = getPath("tasks", _lazyDataDir());
      if (boundary.exists(tasksBackup) && tasksDest && !boundary.exists(tasksDest)) {
        _copyDirRecursive(tasksBackup, tasksDest);
      }

      // 6. Optional: saved works
      if (opts.includeWorks) {
        const worksBackup = path.join(backupFolder, "works");
        const worksDir = getPath("projects", _lazyDataDir());
        if (worksBackup && boundary.exists(worksBackup) && worksDir) {
          _copyDirRecursive(worksBackup, worksDir);
        }
      }

      return {
        success: true,
        restoredFrom: backupFolder,
        // Told to the user: where the conversations actually landed (a live topics/ is never overwritten)
        restoredTopicsTo: topicsRestoredTo,
        timestamp: new Date().toISOString(),
      };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  // ── Get backup status ─────────────────────────────────────────────────────
  ipcMain.handle("get-backup-status", () => {
    try {
      const config = loadConfig();
      return {
        success: true,
        dataPath: _lazyDataDir(),
        hasBackup: !!config.lastBackup,
        lastBackup: config.lastBackup || null,
      };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  // ── Routine agent status ──────────────────────────────────────────────────
  ipcMain.handle("routine-agent-status", async () => {
    try {
      const status = routineAgent.status();
      return { success: true, ...status };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  // ── 3-Zone Profile Export (lightweight portable package) ─────────────
  ipcMain.handle("export-profile", async (_evt) => {
    try {
      const result = await profileExport.exportProfile({ dataDir: _lazyDataDir() });
      return result;
    } catch (e) {
      return _ipcFail(e);
    }
  });

  // ── 3-Zone Workspace Export (heavy optional package) ─────────────
  ipcMain.handle("export-workspace", async (_evt) => {
    try {
      const result = await profileExport.exportWorkspace({ dataDir: _lazyDataDir() });
      return result;
    } catch (e) {
      return _ipcFail(e);
    }
  });

  // ── Import a .yoypk / .yoywk package ─────────────
  ipcMain.handle("import-package", async (_evt, opts = {}) => {
    try {
      if (!opts?.packagePath) {
        const result = await dialog.showOpenDialog(mainWindow, {
          title: "Import YOY Package",
          filters: [{ name: "YOY Packages", extensions: ["yoypk", "yoywk"] }],
          properties: ["openFile"],
        });
        if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
          return { success: false, error: "No package selected" };
        }
        opts = { packagePath: result.filePaths[0] };
      }
      const result = await profileExport.importPackage(opts.packagePath, { dataDir: _lazyDataDir() });
      return result;
    } catch (e) {
      return _ipcFail(e);
    }
  });

  // ── Validate a package ─────────────
  ipcMain.handle("validate-package", async (_evt, opts = {}) => {
    try {
      if (!opts?.packagePath) return { success: false, error: "packagePath required" };
      return profileExport.validatePackage(opts.packagePath);
    } catch (e) {
      return _ipcFail(e);
    }
  });
}

// ── Auto-backup scheduler (called from app startup) ─────────────────────────
function _startAutoBackupScheduler(opts) {
  const { loadConfig, getPath, DATA_DIR,
    getDATA_DIR, CONFIG_FILE, MEMORY_DIR, saveConfig } = opts;
  if (_autoBackupTimer) clearInterval(_autoBackupTimer);
  const config = loadConfig();
  const ab = config.security?.autoBackup;
  if (!ab?.enabled) return;

  const [h, m] = (ab.time || "01:00").split(":").map(Number);
  const freq = ab.frequency || "daily";
  let lastRunDate = null;

  _autoBackupTimer = setInterval(() => {
    const now = new Date();
    const target = new Date(now);
    target.setHours(h, m, 0, 0);

    const shouldRunToday = () => {
      if (freq === "daily") return true;
      if (freq === "weekly") return now.getDay() === 1;
      if (freq === "monthly") return now.getDate() === 1;
      return true;
    };

    if (shouldRunToday() && now >= target && now - target < 60000 && lastRunDate !== now.toDateString()) {
      lastRunDate = now.toDateString();
      _executeAutoBackup(ab, { getPath, dataDir: (typeof getDATA_DIR === 'function' ? getDATA_DIR() : DATA_DIR),
    getDATA_DIR, CONFIG_FILE, MEMORY_DIR, saveConfig });
    }
  }, 60000);
  if (_autoBackupTimer?.unref) _autoBackupTimer.unref();
}

async function _executeAutoBackup(abConfig, opts) {
  const { getPath, DATA_DIR,
    getDATA_DIR, CONFIG_FILE, MEMORY_DIR, saveConfig } = opts;
  try {
    const backupDir = getPath("backups", (typeof getDATA_DIR === 'function' ? getDATA_DIR() : DATA_DIR));
    boundary.mkdir(backupDir, { recursive: true });
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backupFolder = path.join(backupDir, "auto-" + timestamp);
    boundary.mkdir(backupFolder, { recursive: true });

    if (boundary.exists(CONFIG_FILE)) {
      boundary.copy(CONFIG_FILE, path.join(backupFolder, "config.json"));
    }
    if (boundary.exists(MEMORY_DIR)) {
      _copyDirRecursive(MEMORY_DIR, path.join(backupFolder, "memory"));
    }

    // DCI memory backup (THE FIX)
    const dciBase = _getDCIBase();
    if (boundary.exists(dciBase)) {
      _copyDirRecursive(dciBase, path.join(backupFolder, "dci-memory"));
    }

    // Update last backup time
    const config = opts.loadConfig ? opts.loadConfig() : null;
    if (config) {
      config.lastBackup = new Date().toISOString();
      saveConfig(config);
    }

    logger.debug("[AutoBackup] Backup created:", backupFolder);
    return { success: true, path: backupFolder };
  } catch (e) {
    console.error("[AutoBackup] Error:", e.message);
    return { success: false, error: e.message };
  }
}

module.exports = { registerBackupHandlers, _startAutoBackupScheduler };
