

/**
 * File Operation Handlers
 * Extracted from main.js — Wave 3
 *
 * Handles: open-file, open-external, download-and-open, save-data-uri, download-save-as
 */

function registerFileOperationHandlers(ipcMain, deps) {
  const { _isSafePath, _isSafeUrl, BrowserWindow, fs, path } = deps;

  // Single owner for the uniform catch(e) fail envelope — lane (d) de-dup, pure substitution
  // (same shape as the inline twin it replaces; guard-reject envelopes stay inline, different contracts).
  const _ipcFail = (e) => ({ success: false, error: e.message });

  ipcMain.handle("open-file", async (event, filePath) => {
    try {
      if (!_isSafePath(filePath)) return { success: false, error: "Invalid path" };
      const { shell } = require("electron");
      const result = await shell.openPath(filePath);
      return { success: !result, error: result || null };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  ipcMain.handle("open-external", async (event, url) => {
    try {
      if (!_isSafeUrl(url)) return { success: false, error: "Only https/http URLs allowed" };
      const { shell } = require("electron");
      await shell.openExternal(url);
      return { success: true };
    } catch (e) {
      return _ipcFail(e);
    }
  });

// Unicode-safe filename sanitiser — keep letters/digits of ALL languages
// (CJK, Cyrillic…), strip only chars that are illegal in filenames.
// Replaces ASCII-only slug that turned Chinese titles into "_____" garbage.
function _safeFn(name, fallback = "file") {
  return String(name || fallback)
    .replace(/[/\\:]/g, "")            // path separators + Windows drive colon
    .replace(/[<>"|?*\u0000-\u001f]/g, "") // Windows-reserved + control chars
    .replace(/\s+/g, " ")             // collapse whitespace
    .trim()
    .slice(0, 180)
    .replace(/[. ]+$/, "")            // no trailing dots/spaces (Windows)
    || fallback;
}

  ipcMain.handle("download-and-open", async (event, { url, filename }) => {
    try {
      if (!_isSafeUrl(url)) return { success: false, error: "Only https/http URLs allowed" };
      const _os = require("os");
      const { shell } = require("electron");
      const safeName = _safeFn(filename, "download");
      const destPath = path.join(_os.homedir(), "Downloads", safeName);
      // D32-F001: never LAUNCH what we just wrote without routing the path
      // through the same guard "open-file" uses. Otherwise a caller-chosen
      // "x.command" / "x.app" is downloaded and then EXECUTED by shell.openPath.
      if (!_isSafePath(destPath)) {
        return { success: false, error: "Refusing to open: unsafe file path or type" };
      }
      const resp = await fetch(url, { signal: AbortSignal.timeout(30000) });
      if (!resp.ok) return { success: false, error: `HTTP ${resp.status}` };
      const buf = Buffer.from(await resp.arrayBuffer());
      fs.writeFileSync(destPath, buf);
      await shell.openPath(destPath);
      return { success: true, path: destPath };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  ipcMain.handle("save-data-uri", async (event, { dataUri, filename }) => {
    try {
      if (!dataUri?.startsWith("data:")) return { success: false, error: "Invalid data URI" };
      const _os = require("os");
      const safeName = _safeFn(filename, "file");
      const destPath = path.join(_os.homedir(), "Downloads", safeName);
      const base64 = dataUri.split(",")[1];
      fs.writeFileSync(destPath, Buffer.from(base64, "base64"));
      return { success: true, path: destPath };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  ipcMain.handle("download-save-as", async (event, { url, filename }) => {
    try {
      if (!_isSafeUrl(url)) return { success: false, error: "Only https/http URLs allowed" };
      const _os = require("os");
      const { dialog, shell } = require("electron");
      const wins = BrowserWindow.getAllWindows?.() || [];
      const win = wins[0] || null;
      const { canceled, filePath } = await dialog.showSaveDialog(win, {
        defaultPath: path.join(_os.homedir(), "Downloads", filename || "download"),
        buttonLabel: "Save",
      });
      if (canceled || !filePath) return { success: false, canceled: true };
      const resp = await fetch(url, { signal: AbortSignal.timeout(30000) });
      if (!resp.ok) return { success: false, error: `HTTP ${resp.status}` };
      const buf = Buffer.from(await resp.arrayBuffer());
      fs.writeFileSync(filePath, buf);
      return { success: true, path: filePath };
    } catch (e) {
      return _ipcFail(e);
    }
  });
}

module.exports = { registerFileOperationHandlers };
