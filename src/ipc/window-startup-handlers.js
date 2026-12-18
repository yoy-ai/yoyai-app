/**
 * Window, Startup, Account Navigation & Crash Report IPC Handlers
 * Extracted from main.js — Wave 3
 */
const logger = require("../runtime/logger.js");
const boundary = require("../runtime/util/boundary-fs");
function registerWindowStartupHandlers(ipcMain, deps) {
  const { mainWindow: getMainWindow, app, path, loadConfig } = deps;

  function mw() {
    return typeof getMainWindow === "function" ? getMainWindow() : getMainWindow;
  }

  // ── Window Controls ──────────────────────────────────────────────
  ipcMain.handle("window-minimize", () => {
    const w = mw();
    if (w) w.minimize();
    return true;
  });

  ipcMain.handle("window-maximize", () => {
    const w = mw();
    if (w) {
      if (w.isMaximized()) w.unmaximize();
      else w.maximize();
    }
    return true;
  });

  ipcMain.handle("window-close", () => {
    const w = mw();
    try {
      const _cfg = loadConfig();
      if (_cfg.startup?.minimiseToTray && w && !w.isDestroyed()) {
        w.hide();
        return true;
      }
    } catch (e) {
      // Startup config read failed: still fail open to close (the tray decision
      // is best-effort), but a silent swallow hid startup-config corruption.
      logger.debug("[window-close] config read failed — closing: " + ((e && e.message) || String(e)));
    }
    if (w) w.close();
    app.quit();
    return true;
  });

  ipcMain.handle("reload-app", () => {
    const w = mw();
    if (w) w.reload();
    return true;
  });

  // ── Startup Settings ─────────────────────────────────────────────
  ipcMain.handle("set-auto-start", (event, enabled) => {
    try {
      app.setLoginItemSettings({
        openAtLogin: enabled,
        path: process.execPath,
      });
      logger.debug("Auto-start:", enabled ? "ENABLED" : "DISABLED");
      return { success: true };
    } catch (e) {
      console.log("Auto-start error:", e.message);
      return { success: false, error: e.message };
    }
  });

  // ── Account Navigation ───────────────────────────────────────────
  // Single owner for the three account-navigation channels: each awaits
  // loadFile of one renderer page and reports the identical failure shape.
  const _navigateTo = (page) => async () => {
    try {
      const w = mw();
      if (w) {
        await w.loadFile(path.join(__dirname, "..", "renderer", page));
        return { success: true };
      }
      return { success: false, error: "No window" };
    } catch (e) {
      return { success: false, error: e.message };
    }
  };

  ipcMain.handle("account-navigate-main", _navigateTo("index.html"));

  ipcMain.handle("account-navigate-login", _navigateTo("login.html"));

  // ── Crash Reporting ──────────────────────────────────────────────
  ipcMain.handle("submit-crash-report", async (event, crashData) => {
    try {
      const crashDir = path.join(app.getPath("userData"), "crash-reports");
      if (!boundary.exists(crashDir)) boundary.mkdirp(crashDir);
      const id = Date.now().toString(36);
      const entry = {
        id,
        error: crashData.error || "Unknown",
        stack: crashData.stack || "",
        url: crashData.url || "",
        line: crashData.line || 0,
        col: crashData.col || 0,
        timestamp: new Date().toISOString(),
        version: app.getVersion(),
        platform: process.platform,
        memoryUsage: process.memoryUsage(),
      };
      boundary.write(path.join(crashDir, `${id}.json`), JSON.stringify(entry, null, 2));
      console.error("[CrashReport] Saved:", id, entry.error);
      return { success: true, id };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  // ── Version & Config Getters ─────────────────────────────────────
  ipcMain.handle("get-app-version", async () => {
    return { success: true, version: app.getVersion() };
  });
}

module.exports = { registerWindowStartupHandlers };
