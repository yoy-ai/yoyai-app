/**
 * boot-appearance — app identity and dock icon, lifted out of main.js.
 *
 * WHY THIS FILE EXISTS: r126/r127/r130/r131 pin main.js under a 35,300-byte geometry ceiling (band-split doctrine: the
 * orchestrator orchestrates, bands own concerns). main.js had drifted to 35,411 bytes across tonight's sixteen commits
 * and the four ratchets were red on origin/main itself. Extracting this cohesive boot concern is the honest fix — raise
 * no ceiling, move the code to the band that owns it (launch-backlog row 63).
 *
 * Behaviour is byte-for-byte the same two duties that used to sit in main.js:
 *   1. Windows AppUserModelId — without it the OS shows "Electron" in taskbar grouping, notifications and permission
 *      dialogs. Matches package.json build.appId (com.yoyai.app).
 *   2. macOS dock icon — set explicitly from the official YOY logo, because the BrowserWindow 'icon' property only
 *      affects Windows/Linux and dev mode otherwise shows Electron's blue atom in the dock.
 *
 * Both are best-effort: a missing icon or a headless environment must never break boot.
 */
"use strict";

function applyBootAppearance({ app, HQ_CONFIG } = {}) {
  if (!app) return;

  // Windows app identity.
  try {
    const base = "com.yoyai.app";
    app.setAppUserModelId(HQ_CONFIG ? `${base}.${HQ_CONFIG.instanceLock}` : base);
  } catch (e) {
    console.warn("[BOOT] appUserModelId skipped:", e && e.message ? e.message : String(e));
  }

  // macOS dock icon (official logo, not Electron's default).
  if (process.platform === "darwin") {
    try {
      const { nativeImage } = require("electron");
      const dockIconPath = require("path").join(__dirname, "..", "renderer", "icon-mac.png");
      const dockIcon = nativeImage.createFromPath(dockIconPath);
      if (!dockIcon.isEmpty()) app.dock.setIcon(dockIcon);
    } catch (e) {
      console.warn("[BOOT] dock icon skipped:", e && e.message ? e.message : String(e)); // dock not available headless
    }
  }
}

module.exports = { applyBootAppearance };
