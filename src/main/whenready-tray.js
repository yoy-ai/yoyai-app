/**
 * whenReady SYSTEM TRAY — single owner: required once by whenready-orchestrator.js
 * (C184). DI: ctx live getters (mainWindow/HQ_CONFIG read at call time), appRoot = src/.
 * `app` via electron destructure (singleton). showMainWindow = ONE owner of show.
 */
"use strict";
const path = require("path");
const fs = require("fs");

module.exports = function createWhenreadyTray(ctx) {
  return function initWhenreadyTray() {
    // Create system tray
    try {
      // [2026-11-18 Boss] the row of YOY icons next to the clock IS one tray icon per instance. A headless
      // support worker is a back-end process: its main agent starts it and closes it, the user never "uses" it.
      if (process.env.YOY_HEADLESS === "1" || (ctx.HQ_CONFIG && ctx.HQ_CONFIG.headless === true)) {
        return;
      }
      const { Tray, Menu, nativeImage, app } = require("electron");

      // ONE owner (was duplicated in Show-YOY click + double-click); ctx.mainWindow read live at call time.
      const showMainWindow = () => {
        if (ctx.mainWindow) {
          ctx.mainWindow.show();
          ctx.mainWindow.focus();
        }
      };

      // macOS tray bar ~22pt: 512/1024px icon -> corrupted narrow strip (Electron #2360).
      // 19Sep2026 Boss decision: 44x44 template = oversized white blob (eyes/mouth invisible) + x2 tray icons; now official logo 18pt (36px@2x), brand colors kept, no setTemplateImage.
      const _trayIconPath = path.join(ctx.appRoot, "renderer", "trayIconTemplate.png");
      const _iconPngPath = path.join(ctx.appRoot, "renderer", "icon.png");
      const _isWin = process.platform === "win32";
      let trayIcon;
      if (_isWin && fs.existsSync(_iconPngPath)) {
        // Windows tray must show the official white-plate logo (6Nov2026 Boss): trayIconTemplate.png is
        // a black silhouette ONLY macOS recolors (setTemplateImage is a no-op on win32), so use brand-color icon.png (white plate) directly.
        trayIcon = nativeImage.createFromPath(_iconPngPath).resize({ width: 44, height: 44 });
      } else if (fs.existsSync(_trayIconPath)) {
        trayIcon = nativeImage.createFromPath(_trayIconPath);
        // Proper template icon (v2, 19Sep2026): black silhouette with CUTOUT eyes+mouth; macOS
        // auto-recolors white/black for dark/light menu bar. Brand color logo stays in Dock.
        trayIcon.setTemplateImage(true);
      } else if (fs.existsSync(_iconPngPath)) {
        // No-template case: load full icon and resize to 44x44
        trayIcon = nativeImage.createFromPath(_iconPngPath);
        trayIcon = trayIcon.resize({ width: 44, height: 44 });
        if (!_isWin) trayIcon.setTemplateImage(true);
      } else {
        trayIcon = nativeImage.createEmpty();
      }

      const tray = new Tray(
        trayIcon.isEmpty()
          ? nativeImage.createFromDataURL(
              "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAABHNCSVQICAgIfAhkiAAAAAlwSFlzAAAAdgAAAHYBTnsmCAAAABl0RVh0U29mdHdhcmUAd3d3Lmlua3NjYXBlLm9yZ5vuPBoAAAE5SURBVDiNpZM9S8NAGMf/l6RJk9YXbFWsgu1XqIgXD4IePHjx4sEP4MmjH8GTV0Hw4sGPoKB48eLNizcPgpImTZr0g9YHN0Zxk5Y2BvIwkpTzPud9fsp5n2NJmvRBlmUJlmXZAJgCl8ARcAPMAk+BLrABzAIzwBiQB+LAOlAHroEr4Aq4Aq6Am8AYcA1MAJPAEDAIZIEIkAYSwCgwCowCo0A/MASMAdPAInAOnAMXwAVwDlwAE0ALuARGgWEgB8SAEWAEGANGgVFgDBgHxoEpYAKYASaBcWASmAQmgQlgAhgHxoERYAwYBUaBUWAMGAfGgSlgApgEJoAJYBwYB0aBUWAMGAfGgSlgApgEJoAJYBwYB0aBUWAMGAfGgSlgApgEJoAJYBwYB0aBUWAMGAfGgSlgApgEJoAJYBBy4AP6lP0/9Q5rU7AAAAABJRU5ErkJggg==",
            )
          : trayIcon,
      );

      const contextMenu = Menu.buildFromTemplate([
        {
          label: "Show YOY",
          click: showMainWindow,
        },
        {
          label: "Settings",
          click: () => {
            try {
              if (ctx.mainWindow && !ctx.mainWindow.isDestroyed()) {
                ctx.mainWindow.show();
                ctx.mainWindow.webContents.send("open-settings");
              }
            } catch (e) {
              console.log("[P0] Menu settings error:", e.message);
            }
          },
        },
        { type: "separator" },
        {
          label: "Quit",
          click: () => {
            app.quit();
          },
        },
      ]);

      tray.setToolTip(ctx.HQ_CONFIG ? `YOY AI - ${ctx.HQ_CONFIG.displayName}` : "YOY - AI Agent");
      tray.setContextMenu(contextMenu);

      tray.on("double-click", showMainWindow);

      console.log("System tray created");
    } catch (e) {
      console.log("System tray not available:", e.message);
    }
  };
};
