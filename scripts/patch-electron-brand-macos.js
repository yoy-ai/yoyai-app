#!/usr/bin/env node
/**
 * patch-electron-brand-macos.js
 *
 * WHY THIS EXISTS
 * ---------------
 * In dev mode macOS runs `node_modules/electron/dist/Electron.app`, so every
 * LaunchServices surface (Dock tooltip, Privacy & Security permission prompts,
 * Force Quit list, menu bar) reads the STOCK Electron bundle identity:
 *     CFBundleName        = "Electron"
 *     CFBundleDisplayName = "Electron"
 *     CFBundleIconFile    = "electron.icns"
 * That is why hovering our Dock icon said "Electron" instead of "YOY AI",
 * and why the macOS privacy dialogs asked about "Electron".
 *
 * `app.setName()` / `app.dock.setIcon()` in src/main.js only affect the RUNNING
 * process (menu bar + live dock tile) — they cannot change the bundle identity
 * macOS reads at launch. The bundle Info.plist is the only real source.
 *
 * Previously this was hand-patched ad hoc (one repo said "YOYAI", another said
 * "YOY AI AGENT", a fresh `npm install` reverted both to "Electron"). This
 * script makes it durable and uniform: one brand string, applied by postinstall.
 *
 * WHAT IT CHANGES
 * ---------------
 *   CFBundleName        -> "YOY AI"
 *   CFBundleDisplayName -> "YOY AI"
 *   CFBundleIconFile    -> "yoy"   (contents copied from src/renderer/icon.icns)
 *
 * WHAT IT DELIBERATELY DOES NOT CHANGE
 * ------------------------------------
 *   CFBundleIdentifier stays "com.github.Electron".
 *   Changing the bundle id would silently REVOKE user TCC grants (Screen
 *   Recording, Accessibility, Microphone) because macOS keys those on the
 *   bundle id — our own automation would break on the next launch.
 *
 * SAFETY
 * ------
 * - macOS only. No-op elsewhere (Windows branding lives in patch-electron-icon.js).
 * - Soft-fails (exit 0) on any error so `npm install` / `postinstall` never breaks.
 * - Idempotent: skips when the plist already carries the right values.
 * - One-time backup of the stock plist at Info.plist.yoy-orig.
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFileSync } = require("child_process");

const BRAND = "YOY AI";
const ICON_NAME = "yoy";
const ROOT = path.join(__dirname, "..");
const APP = path.join(ROOT, "node_modules", "electron", "dist", "Electron.app");
const PLIST = path.join(APP, "Contents", "Info.plist");
const PLIST_BAK = PLIST + ".yoy-orig";
const RES_DIR = path.join(APP, "Contents", "Resources");
const ICON_SRC = path.join(ROOT, "src", "renderer", "icon.icns");
const ICON_DEST = path.join(RES_DIR, ICON_NAME + ".icns");
const LSREGISTER =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

function log(msg) {
  console.log(`[patch-electron-brand-macos] ${msg}`);
}

function pb(args) {
  return execFileSync("/usr/libexec/PlistBuddy", args, { encoding: "utf8" });
}

function getKey(key) {
  try {
    return pb(["-c", `Print :${key}`, PLIST]).trim();
  } catch {
    return null;
  }
}

function setKey(key, value) {
  if (getKey(key) !== null) {
    pb(["-c", `Set :${key} ${value}`, PLIST]);
  } else {
    pb(["-c", `Add :${key} string ${value}`, PLIST]);
  }
}

function main() {
  if (os.platform() !== "darwin") {
    log("not macOS — skipping");
    return;
  }
  if (!fs.existsSync(PLIST)) {
    log("electron Info.plist not found (electron not installed?) — skipping");
    return;
  }

  // One-time backup of the stock plist so a bad patch is always recoverable.
  if (!fs.existsSync(PLIST_BAK)) {
    try {
      fs.copyFileSync(PLIST, PLIST_BAK);
      log(`backed up stock plist -> ${path.basename(PLIST_BAK)}`);
    } catch (e) {
      log(`backup failed (continuing): ${e.message}`);
    }
  }

  const nameOk = getKey("CFBundleName") === BRAND;
  const dispOk = getKey("CFBundleDisplayName") === BRAND;
  const iconOk = getKey("CFBundleIconFile") === ICON_NAME && fs.existsSync(ICON_DEST);

  if (nameOk && dispOk && iconOk) {
    log(`already branded "${BRAND}" — nothing to do`);
    return;
  }

  // 1) Icon payload first, so the plist never points at a missing file.
  if (fs.existsSync(ICON_SRC)) {
    try {
      fs.copyFileSync(ICON_SRC, ICON_DEST);
      setKey("CFBundleIconFile", ICON_NAME);
      log(`icon installed -> Resources/${ICON_NAME}.icns`);
    } catch (e) {
      log(`icon step failed (continuing): ${e.message}`);
    }
  } else {
    log("src/renderer/icon.icns missing — keeping existing icon");
  }

  // 2) Display names — CFBundleDisplayName is what the Dock tooltip and permission dialogs read.
  //    CFBundleName is NOT a branding field here: Electron resolves `<CFBundleName> Helper.app` inside
  //    Contents/Frameworks, so renaming it to the short brand while the product is "YOY AI AGENT" made
  //    every launch abort with "Unable to find helper app" (SIGTRAP). Brand the display name only.
  try {
    const productName = require(path.join(ROOT, "package.json")).build?.productName || "YOY AI AGENT";
    setKey("CFBundleName", productName);
    setKey("CFBundleDisplayName", BRAND);
    log(`CFBundleName -> "${productName}" (product) · CFBundleDisplayName -> "${BRAND}"`);
  } catch (e) {
    log(`name patch failed: ${e.message}`);
    return;
  }

  // 3) Refresh LaunchServices' cached metadata (best effort; relaunch still needed).
  try {
    execFileSync(LSREGISTER, ["-f", APP], { stdio: "ignore" });
    log("LaunchServices re-registered");
  } catch {
    /* not fatal */
  }

  log(`done — "${BRAND}" (takes effect on next app launch)`);
}

try {
  main();
} catch (e) {
  log(`unexpected error (ignored so install never breaks): ${e.message}`);
}
process.exit(0);
