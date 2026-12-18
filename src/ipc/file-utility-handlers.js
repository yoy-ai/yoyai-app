const { writeJsonAtomicSync } = require("../runtime/util/atomic-write");
/**
 * File Utility IPC Handlers
 * Extracted from main.js — Wave 3
 */
function registerFileUtilityHandlers(ipcMain, deps) {
  const { app, dialog, fs, path, getPath, DATA_DIR,
    getDATA_DIR, logger } = deps;

  // Lazy DATA_DIR resolution (module loads before app.whenReady sets DATA_DIR)
  const _lazyDataDir = () => (typeof getDATA_DIR === 'function' ? getDATA_DIR() : DATA_DIR);
  const _log = logger || { debug: () => {}, error: () => {}, info: () => {}, warn: () => {} };

  // [DEBT lane (d) #1 2026-11-19] single owner for the catch-path IPC fail envelope:
  // every catch below returns the identical { success:false, error } shape via _ipcFail.
  const _ipcFail = (e) => ({ success: false, error: e.message });

  ipcMain.handle("set-api-region", async (event, region) => {
    try {
      const { setApiRegion } = require("../ai/engine");
      setApiRegion(region === "china" ? "china" : "international");
      const configPath = getPath("config", _lazyDataDir()); // [FIX 2026-09-15] globalDataDir was undefined
      let cfg = {};
      if (fs.existsSync(configPath)) cfg = JSON.parse(fs.readFileSync(configPath, "utf8"));
      cfg.apiRegion = region === "china" ? "china" : "international"; /* [FIX 2026-11-07 P3-smoke] persist the coerced value (same rule as the engine call above) — raw IPC input like "bogus" was being persisted verbatim */
      writeJsonAtomicSync(configPath, cfg, 2); /* atomic [ame port 2026-11-01] — [FIX 2026-11-07 P3-smoke] util already JSON.stringify's; passing a pre-stringified string double-encoded config.json (JSON.parse returned a STRING → whole app config silently fell back to defaults, same blast radius as the 2026-09-23 BOM wipe) */
      _log.debug(`[Main] API region set to: ${region}`);
      return { success: true };
    } catch (e) {
      _log.debug("[Main] Failed to set API region:", e.message);
      return _ipcFail(e);
    }
  });

  ipcMain.handle("show-item-in-folder", async (event, filePath) => {
    try {
      if (!filePath || typeof filePath !== "string") return { success: false, error: "Invalid path" };
      const { shell } = require("electron");
      shell.showItemInFolder(filePath);
      return { success: true };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  ipcMain.handle("open-with-dialog", async (event, filePath) => {
    try {
      if (!filePath || typeof filePath !== "string") return { success: false, error: "Invalid path" };
      // [FIX 2026-10-28 AME v3 drain] SECURITY: the previous code interpolated the
      // IPC-supplied path into a shell string and "sanitised" it by stripping only
      // double quotes. Both branches were still injectable:
      //   darwin : \" escaping does not neutralise $(...) or backticks
      //   win32  : cmd metacharacters & | ^ %VAR% survive quote-stripping
      // Now use execFile with an argument array so no shell is involved, and
      // report the real outcome instead of an unconditional success.
      const { execFile } = require("child_process");
      if (process.platform === "darwin") {
        const revealErr = await new Promise((resolve) => {
          execFile("open", ["-R", filePath], { windowsHide: true }, (err) => resolve(err || null));
        });
        if (!revealErr) return { success: true };
        const openErr = await new Promise((resolve) => {
          execFile("open", [filePath], { windowsHide: true }, (err) => resolve(err || null));
        });
        return openErr ? { success: false, error: openErr.message } : { success: true };
      }
      const rundllErr = await new Promise((resolve) => {
        execFile(
          "rundll32",
          ["shell32.dll,OpenAs_RunDLL", filePath],
          { windowsHide: true },
          (err) => resolve(err || null)
        );
      });
      if (!rundllErr) return { success: true };
      // Fall back to Electron's own opener (also shell-free).
      try {
        const { shell } = require("electron");
        const shellErr = await shell.openPath(filePath);
        return shellErr ? { success: false, error: shellErr } : { success: true };
      } catch (e) {
        return { success: false, error: rundllErr.message || e.message };
      }
    } catch (e) {
      return _ipcFail(e);
    }
  });

  ipcMain.handle("download-file", async (event, { sourcePath, filename }) => {
    try {
      if (!sourcePath) return { success: false, error: "No source path provided" };
      const defaultName = filename || path.basename(sourcePath);
      const downloadsDir = app.getPath("downloads") || app.getPath("home");
      const { filePath: savePath } = await dialog.showSaveDialog({
        defaultPath: path.join(downloadsDir, defaultName),
        title: "Save File",
      });
      if (!savePath) return { success: false, cancelled: true };
      fs.copyFileSync(sourcePath, savePath);
      return { success: true, path: savePath };
    } catch (e) {
      return _ipcFail(e);
    }
  });
}

module.exports = { registerFileUtilityHandlers };
