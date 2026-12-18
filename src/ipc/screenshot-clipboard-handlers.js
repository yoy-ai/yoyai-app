const path = require("path");
const logger = require("../runtime/logger.js");
const { dialog } = require("electron");
const boundary = require("../runtime/util/boundary-fs");

function register(ipcMain, deps) {
  const { mainWindow, DATA_DIR, getDATA_DIR, getPath, checkSecurity, YOY_RELEASE_VERSION, HQ_CONFIG } = deps;

  // Lazy DATA_DIR resolution (module loads before app.whenReady sets DATA_DIR)
  const _lazyDataDir = () => (typeof getDATA_DIR === "function" ? getDATA_DIR() : DATA_DIR);

  // ---- SCREENSHOT ----
  // [DEBT 2026-11-13] ONE owner for "capture primary screen -> write a timestamped
  // PNG under <projects>/screenshots -> return its path". The body was typed twice
  // (the "screenshot" channel and the "take-screenshot" compat alias) and the copies
  // had already drifted: only one of them logged the saved path, so the same capture
  // succeeded invisibly on the other. Both channels stay registered - preload and the
  // P3 smoke census pin all seven names - only the mechanism is shared.
  async function _captureAndSaveScreenshot() {
    const { desktopCapturer } = require("electron");
    const sources = await desktopCapturer.getSources({
      types: ["screen"],
      thumbnailSize: { width: 1920, height: 1080 },
    });
    if (sources.length === 0) return null;
    const worksDir = path.join(getPath("projects", _lazyDataDir()), "screenshots");
    if (!boundary.exists(worksDir)) boundary.mkdir(worksDir, { recursive: true });
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const screenshotPath = path.join(worksDir, `screenshot_${timestamp}.png`);
    boundary.write(screenshotPath, sources[0].thumbnail.toPNG());
    logger.debug("Screenshot saved to:", screenshotPath);
    return screenshotPath;
  }

  // One security-gated handler body for both channel names; only the trace label differs.
  const _screenshotHandler = (label) => async () => {
    if (!checkSecurity("screenCapture")) {
      logger.debug(`[SECURITY] ${label} BLOCKED - screenCapture not enabled`);
      return { blocked: true, error: "Screen capture disabled. Enable in Security settings." };
    }
    try {
      return await _captureAndSaveScreenshot();
    } catch (e) {
      console.log(`${label} error:`, e);
      return null;
    }
  };

  ipcMain.handle("screenshot", _screenshotHandler("Screenshot"));
  // Also handle take-screenshot for compatibility (SECURITY GATED)
  ipcMain.handle("take-screenshot", _screenshotHandler("take-screenshot"));

  // ---- CLIPBOARD ----
  // [A4 row 186 2026-12-12] Restore the read gate that ff02b1235 (2026-08-06) dropped when it
  // extracted these handlers out of src/main.js. The renderer Web API path
  // (navigator.clipboard.readText) is gated by the window-init permission handlers on
  // inputControl; without this gate the IPC path reads the clipboard with inputControl off
  // and in locked mode (18/18 probe rows, 0 checkSecurity calls), a side door around that gate.
  // Shape restored verbatim from main.js@ff02b1235^ (lines 7325-7335): denied -> "".
  ipcMain.handle("clipboard-read", async (event, format) => {
    if (!checkSecurity("inputControl")) {
      logger.debug("[SECURITY] clipboard-read BLOCKED");
      return "";
    }
    const { clipboard } = require("electron");
    // format defaults HERE (single owner): preload may forward undefined when the
    // renderer calls getClipboard() bare — clipboard.read() with no format throws
    // "Insufficient number of arguments" (queue row src::launch::src/preload.js::133).
    const items = clipboard.read(format || "text");
    return items;
  });

  ipcMain.handle("clipboard-write", async (event, text) => {
    const { clipboard } = require("electron");
    clipboard.writeText(String(text || ""));
    return true;
  });

  // ---- DIRECTORY DIALOGS ----
  // ONE body, two registered names (both pinned by preload + the P3 smoke census).
  const _selectDirectory = async () => {
    const result = await dialog.showOpenDialog(mainWindow, { properties: ["openDirectory"] });
    return result.canceled ? null : result.filePaths[0];
  };

  ipcMain.handle("select-directory", _selectDirectory);
  ipcMain.handle("select-directory-2", _selectDirectory);

  // ---- VERSION ----
  ipcMain.handle("get-version", () => {
    return {
      version: YOY_RELEASE_VERSION,
      electronVersion: process.versions.electron,
      build: HQ_CONFIG ? HQ_CONFIG.displayName : "YOY AI (standard)",
      devMode: HQ_CONFIG?.devMode === true,
      dataRoot: _lazyDataDir(),
      platform: process.platform,
    };
  });
}

module.exports = { register };
