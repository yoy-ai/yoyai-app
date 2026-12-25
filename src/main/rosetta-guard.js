"use strict";
/**
 * rosetta-guard.js — one-time notice: INTEL (x64) build running on Apple Silicon.
 * ─────────────────────────────────────────────────────────────────────────
 * WHY (2026-12-21): macOS Tahoe 26.4+ shows "Support Ending for Intel-based Apps"
 * when a Rosetta-translated app launches; Rosetta ships through macOS 27 and is
 * removed in macOS 28. Apple Silicon users who grabbed the x64 DMG by mistake
 * get that scary warning and a ticking clock. We ship a native arm64 DMG — tell
 * the user, once per version, and link them to it.
 *
 * Rules: only fires when app.runningUnderARM64Translation is true (Electron's
 * official signal); never blocks startup (called from a delayed timer);
 * every step fail-open (advisory only); shown once per app version.
 *
 * License: YOY Proprietary
 */

const fs = require("fs");
const path = require("path");

const DOWNLOAD_URL = "https://yoyai.io/download";
const FLAG_FILE = "rosetta-warned.json";

function isRosetta(app, platform) {
  try {
    return (platform || process.platform) === "darwin" && !!(app && app.runningUnderARM64Translation);
  } catch (_e) {
    return false;
  }
}

function _flagPath(app) {
  try {
    return path.join(app.getPath("userData"), FLAG_FILE);
  } catch (_e) {
    return null;
  }
}

function _alreadyWarned(app, version) {
  try {
    const p = _flagPath(app);
    if (!p || !fs.existsSync(p)) return false;
    const j = JSON.parse(fs.readFileSync(p, "utf8")) || {};
    return String(j.version || "") === String(version || "");
  } catch (_e) {
    return false;
  }
}

function _markWarned(app, version) {
  try {
    const p = _flagPath(app);
    if (p) fs.writeFileSync(p, JSON.stringify({ version: version || "", at: Date.now() }));
  } catch (e) {
    // advisory only — a failed flag write must never break the notice or boot
    console.debug("[rosetta-guard] flag write failed:", e && e.message);
  }
}

/**
 * Show the notice when (and only when) this is the Intel build on Apple Silicon.
 * deps are injectable for tests. Returns true when the app IS running translated.
 */
function maybeWarnRosetta({ app, logger, dialog, shell, version, platform } = {}) {
  if (!isRosetta(app, platform)) return false;
  try {
    logger?.warn?.(
      "[Rosetta] Intel build running on Apple Silicon — Apple removes Rosetta in macOS 28. " +
        "Prompting for the Apple Silicon build: " +
        DOWNLOAD_URL,
    );
  } catch (e) {
    // logging must never break the guard
    console.debug("[rosetta-guard] logger failed:", e && e.message);
  }
  try {
    if (_alreadyWarned(app, version)) return true;
    const d = dialog || require("electron").dialog;
    const sh = shell || require("electron").shell;
    const answer = d.showMessageBoxSync({
      type: "warning",
      title: "YOY — Intel build on Apple Silicon",
      message: "You're running the Intel version of YOY on an Apple Silicon Mac",
      detail:
        "Apple is ending Rosetta support (it is removed in macOS 28). " +
        "Download the Apple Silicon build so YOY keeps working on future macOS versions.",
      buttons: ["Download Apple Silicon build", "Later"],
      defaultId: 0,
      cancelId: 1,
    });
    if (answer === 0 && sh && typeof sh.openExternal === "function") sh.openExternal(DOWNLOAD_URL);
    _markWarned(app, version);
  } catch (e) {
    // a broken dialog must never block startup
    console.debug("[rosetta-guard] dialog failed:", e && e.message);
  }
  return true;
}

module.exports = { maybeWarnRosetta, isRosetta, DOWNLOAD_URL, FLAG_FILE };
