"use strict";
/**
 * drive-situation.js — the ONE owner for "what do we know about the user's Drive?"
 *
 * WHY [Boss directive 2026-12-23]: Drive had connectors (Google Drive /
 * OneDrive / iCloud Drive / Dropbox) but NO single owner for awareness — the
 * read logic lived inside the user-situation registry. Every other surface
 * (email, calendar, knowledge) already had a home; Drive did not, so any
 * improvement to Drive awareness meant editing the registry again.
 *
 * DESIGN (same two layers as the KB):
 *   • METADATA is always available — which files exist, when they changed.
 *     Bounded to the most recent N for the prompt.
 *   • CONTENT is NEVER read here. File bodies are fetched on demand through
 *     the connector tools only when the user actually asks for them.
 *
 * Source: <dataDir>/calendar-drive-sync-state.json — written by the incremental
 * Calendar/Drive sync engine (calendar-drive-sync.js). Pure cache read: NO API.
 * Fail-open: a broken state file drops the block, never the prompt.
 */

const DRIVE_SITUATION_MAX_ITEMS = 5;
const DRIVE_TTL_MS = 60 * 1000;

const _cache = { at: 0, text: "" };

/** All usable cached Drive files, newest modified first (never throws). */
function _readStateFiles() {
  const fs = require("fs");
  const paths = require("../runtime/paths");
  const dataDir = typeof paths.getDataDir === "function" ? paths.getDataDir() : undefined;
  if (!dataDir) return [];
  const stateFile = paths.getPath("calendarDriveSyncState", dataDir);
  if (!fs.existsSync(stateFile)) return [];
  let st = {};
  try {
    st = JSON.parse(fs.readFileSync(stateFile, "utf8")) || {};
  } catch (err) {
    console.warn("[drive-situation] unreadable sync state:", err && err.message ? err.message : err);
    return [];
  }
  const files = st.files && typeof st.files === "object" ? Object.values(st.files) : [];
  const usable = files.filter((x) => x && x.name);
  usable.sort((a, b) => String(b.modifiedTime || "").localeCompare(String(a.modifiedTime || "")));
  return usable;
}

/**
 * Bounded TEXT block for the prompt: the most recently changed Drive files.
 * Returns "" when there is no sync state (Drive not connected / never synced).
 */
function getDriveSituation() {
  if (_cache.at > 0 && Date.now() - _cache.at < DRIVE_TTL_MS) return _cache.text;
  let text = "";
  try {
    const usable = _readStateFiles();
    if (usable.length) {
      const rows = usable.slice(0, DRIVE_SITUATION_MAX_ITEMS).map((x) => {
        const when = x.modifiedTime ? String(x.modifiedTime).slice(0, 10) : "";
        return "• " + String(x.name).slice(0, 60) + (when ? " (" + when + ")" : "");
      });
      text = "Drive files recently changed (" + usable.length + " cached):\n" + rows.join("\n");
    }
  } catch (e) {
    console.debug("[drive] situation skipped:", (e && e.message) || e); // fail-open
    text = "";
  }
  _cache.at = Date.now();
  _cache.text = text;
  return text;
}

/** Drop the 60s cache — called by the registry invalidate() on connect/disconnect + sync writes. */
function invalidate() {
  _cache.at = 0;
  _cache.text = "";
}

module.exports = {
  getDriveSituation,
  invalidate,
  DRIVE_SITUATION_MAX_ITEMS,
  DRIVE_TTL_MS,
};
