"use strict";
/**
 * Installed-apps inventory — ONE scan of the machine, cached, fail-open.
 *
 * WHY [Boss directive 2026-12-22]: the user-situation registry had integrations,
 * email, calendar, vault logins, MCP + skills — but NOT which apps are actually
 * installed on this computer. Without that the model cannot say "you already
 * have Excel / FileZilla — I'll do it there" and has to ask the user what they
 * have. That is exactly the "user forgot what they can already do" case.
 *
 * Cost: one fs readdir of /Applications + ~/Applications + /System/Applications.
 * Apps change rarely, so the list is cached for 10 minutes (invalidate() drops
 * it on demand). Never throws: a missing directory reads as [] and only that
 * one source is lost.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const APPS_TTL_MS = 10 * 60 * 1000;
const MAX_APPS = 200; // hard bound on the list we ever return (a real Mac has ~80)

let _cache = { at: 0, names: null };

/** Drop the cached list so the next read re-scans (e.g. after an install). */
function invalidate() {
  _cache = { at: 0, names: null };
}

/** List directory entries; strip .app suffix for macOS bundles. Never throws. */
function _readDir(dir, { stripApp = true } = {}) {
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    const out = [];
    for (const d of entries) {
      if (!d.isDirectory() && !d.isSymbolicLink()) continue;
      const name = d.name;
      if (stripApp) {
        if (!name.toLowerCase().endsWith(".app")) continue;
        out.push(name.replace(/\.app$/i, ""));
      } else {
        if (name.startsWith(".")) continue;
        out.push(name);
      }
    }
    return out.filter(Boolean);
  } catch (e) {
    console.debug("[usr-apps] dir skipped:", (e && e.message) || e);
    return [];
  }
}

function _dirs() {
  const home = os.homedir();
  if (process.platform === "darwin") {
    return ["/Applications", path.join(home, "Applications"), "/System/Applications"];
  }
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    return [path.join(local, "Programs")];
  }
  return [path.join(home, "Applications"), "/usr/share/applications"];
}

/** Sorted, de-duplicated list of installed app names (cached 10 min). */
function listInstalledApps() {
  if (_cache.names !== null && _cache.at > 0 && Date.now() - _cache.at < APPS_TTL_MS) {
    return _cache.names;
  }
  const seen = new Set();
  const stripApp = process.platform !== "win32";
  for (const dir of _dirs()) {
    for (const n of _readDir(dir, { stripApp })) seen.add(n);
  }
  const names = Array.from(seen)
    .sort((a, b) => a.localeCompare(b))
    .slice(0, MAX_APPS);
  _cache = { at: Date.now(), names };
  return names;
}

module.exports = { listInstalledApps, invalidate, APPS_TTL_MS, MAX_APPS };
