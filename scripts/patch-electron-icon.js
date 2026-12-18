#!/usr/bin/env node
/**
 * patch-electron-icon.js
 *
 * WHY THIS EXISTS
 * ---------------
 * In dev mode the app runs `node_modules/electron/dist/electron.exe`, and Windows
 * takes the taskbar / Alt-Tab icon from the ICON RESOURCE EMBEDDED IN THE EXE —
 * not from `BrowserWindow({ icon })`. Electron ships its own logo there, so the
 * app showed the Electron logo (and "Electron" in some shell surfaces) no matter
 * what `src/renderer/icon.ico` contained.
 *
 * This script stamps the YOY AI icon + product metadata into electron.exe using
 * rcedit, so every YOY window shows the official YOY AI logo and name.
 *
 * It is wired to `npm run postinstall` so a fresh `npm install` (which restores
 * the stock electron.exe) self-heals instead of silently reverting the branding.
 *
 * SAFETY
 * ------
 * - Windows only. No-op elsewhere.
 * - Soft-fails (exit 0) if rcedit or the icon is missing, so `npm install` never breaks.
 * - Idempotent: skips when electron.exe already reports ProductName "YOY AI".
 * - Keeps a one-time backup at electron-original.exe.
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawnSync } = require("child_process");

const PRODUCT_NAME = "YOY AI";
const ROOT = path.join(__dirname, "..");
const DIST = path.join(ROOT, "node_modules", "electron", "dist");
const EXE = path.join(DIST, "electron.exe");
const BACKUP = path.join(DIST, "electron-original.exe");
const ICON = path.join(ROOT, "src", "renderer", "icon.ico");

function log(msg) {
  console.log(`[patch-electron-icon] ${msg}`);
}

function findRcedit() {
  const candidates = [];
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    const cache = path.join(localAppData, "electron-builder", "Cache", "winCodeSign");
    if (fs.existsSync(cache)) {
      for (const dir of fs.readdirSync(cache)) {
        const p = path.join(cache, dir, "rcedit-x64.exe");
        if (fs.existsSync(p)) candidates.push(p);
      }
    }
  }
  candidates.push(path.join(ROOT, "node_modules", "rcedit", "bin", "rcedit-x64.exe"));
  candidates.push(path.join(ROOT, "node_modules", ".bin", "rcedit.cmd"));
  return candidates.find((c) => fs.existsSync(c)) || null;
}

function alreadyPatched() {
  try {
    const { execFileSync } = require("child_process");
    const out = execFileSync(
      "powershell",
      ["-NoProfile", "-Command", `(Get-Item '${EXE}').VersionInfo.ProductName`],
      { encoding: "utf8" }
    );
    return out.trim() === PRODUCT_NAME;
  } catch {
    return false;
  }
}

function main() {
  if (os.platform() !== "win32") {
    log("not Windows — skipping");
    return;
  }
  if (!fs.existsSync(EXE)) {
    log("electron.exe not found — skipping");
    return;
  }
  if (!fs.existsSync(ICON)) {
    log("src/renderer/icon.ico missing — skipping");
    return;
  }
  if (alreadyPatched()) {
    log("electron.exe already branded as YOY AI — nothing to do");
    return;
  }
  const rcedit = findRcedit();
  if (!rcedit) {
    log("rcedit not found (electron-builder cache) — skipping, icon not patched");
    return;
  }

  if (!fs.existsSync(BACKUP)) {
    try {
      fs.copyFileSync(EXE, BACKUP);
      log("backed up stock exe -> electron-original.exe");
    } catch (e) {
      log(`backup skipped: ${e.message}`);
    }
  }

  const args = [
    EXE,
    "--set-icon",
    ICON,
    "--set-version-string",
    "ProductName",
    PRODUCT_NAME,
    "--set-version-string",
    "FileDescription",
    PRODUCT_NAME,
    "--set-version-string",
    "CompanyName",
    PRODUCT_NAME,
    "--set-version-string",
    "LegalCopyright",
    PRODUCT_NAME,
    "--set-version-string",
    "InternalName",
    PRODUCT_NAME,
    "--set-version-string",
    "OriginalFilename",
    "YOY AI.exe",
  ];

  const res = spawnSync(rcedit, args, { encoding: "utf8" });
  if (res.status === 0) {
    log(`electron.exe branded as ${PRODUCT_NAME} with YOY icon`);
  } else {
    log(
      `rcedit failed (status ${res.status}) — likely electron.exe is running. ` +
        `Close all YOY windows and re-run: node scripts/patch-electron-icon.js`
    );
    if (res.stderr) log(res.stderr.trim().slice(0, 500));
  }
}

try {
  main();
} catch (e) {
  log(`unexpected error (non-fatal): ${e.message}`);
}
process.exit(0);
