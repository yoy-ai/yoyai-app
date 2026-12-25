"use strict";

/**
 * calendar-drive-sync.js
 *
 * Incremental sync engine for Google Calendar + Google Drive.
 *
 * WHY THIS EXISTS
 *   src/integrations/connectors/google-calendar.js and google-drive.js only do
 *   full, one-shot fetches — nothing is remembered between questions, so every
 *   "what's on my calendar?" / "find my file" hits the API in full. That is the
 *   single root cause of slow + reactive calendar/drive behaviour.
 *
 * HOW (desktop app → no public webhook → delta tokens + polling)
 *   Calendar : events.list with syncToken (Google's official incremental sync)
 *              - first run  : timeMin=<now - lookbackDays>, singleEvents=true, maxResults<=250
 *              - later runs : syncToken=<nextSyncToken> ONLY
 *                             (syncToken is incompatible with timeMin/timeMax/q/orderBy/updatedMin)
 *              - expired token → HTTP 410 GONE → wipe that calendar's cache, full resync
 *   Drive    : changes/startPageToken → changes?pageToken=...
 *              - newStartPageToken arrives on the last page
 *              - 410 GONE → reset the token and re-seed from files.list
 *
 * STATE  <dataDir>/calendar-drive-sync-state.json   (atomic write, tmp + rename)
 * CACHE  events{} keyed by event id, files{} keyed by file id — both capped.
 */

const fs = require("fs");
const path = require("path");

const STATE_FILE = "calendar-drive-sync-state.json";
const MAX_EVENTS = 1000;
const MAX_FILES = 1000;
const PAGE_GUARD = 60;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Google returns 410 GONE (or a message mentioning the sync token) when a delta token is dead. */
function isGoneError(e) {
  const msg = String((e && e.message) || e || "");
  return /(^|\D)410(\D|$)/.test(msg) || /\bGONE\b/i.test(msg) || /sync\s*token/i.test(msg);
}

class CalendarDriveSync {
  /**
   * @param {object} opts
   * @param {string} opts.dataDir          app.getPath('userData')
   * @param {object} [opts.calendar]       GoogleCalendarConnector instance
   * @param {object} [opts.drive]          GoogleDriveConnector instance
   * @param {function} [opts.now]          clock injection (tests)
   */
  constructor(opts = {}) {
    this.dataDir = opts.dataDir;
    this.calendar = opts.calendar || null;
    this.drive = opts.drive || null;
    this.now = opts.now || (() => Date.now());
    this._state = null;
  }

  // ── state ────────────────────────────────────────────────────────────────

  _statePath() {
    return path.join(this.dataDir, STATE_FILE);
  }

  _load() {
    if (this._state) return this._state;
    let s = null;
    try {
      s = JSON.parse(fs.readFileSync(this._statePath(), "utf8"));
    } catch (_) {
      s = null;
    }
    if (!s || typeof s !== "object") s = {};
    if (!s.sources || typeof s.sources !== "object") s.sources = {};
    if (!s.events || typeof s.events !== "object") s.events = {};
    if (!s.files || typeof s.files !== "object") s.files = {};
    this._state = s;
    return s;
  }

  _save() {
    const st = this._load();
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      const tmp = this._statePath() + ".tmp";
      fs.writeFileSync(tmp, JSON.stringify(st), "utf8");
      fs.renameSync(tmp, this._statePath());
      // [usr 2026-12-23] A fresh sync just rewrote the drive file cache; drop the
      // USR drive cache so the prompt sees the new files on the very next turn
      // (was: up to 60s of stale "recently changed" list). Fail-open.
      try {
        require("../runtime/sdk/user-situation-registry").invalidateSafe();
      } catch (e) {
        console.debug("[usr] drive-sync invalidate skipped:", (e && e.message) || e); // fail-open
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  _prune(st) {
    const evIds = Object.keys(st.events);
    if (evIds.length > MAX_EVENTS) {
      evIds.sort((a, b) => String(st.events[a].start || "").localeCompare(String(st.events[b].start || "")));
      for (let i = 0; i < evIds.length - MAX_EVENTS; i++) delete st.events[evIds[i]];
    }
    const fIds = Object.keys(st.files);
    if (fIds.length > MAX_FILES) {
      fIds.sort((a, b) => String(st.files[a].modifiedTime || "").localeCompare(String(st.files[b].modifiedTime || "")));
      for (let i = 0; i < fIds.length - MAX_FILES; i++) delete st.files[fIds[i]];
    }
  }

  // ── calendar ─────────────────────────────────────────────────────────────

  _compactEvent(ev, calendarId) {
    const s = ev.start || {};
    const e = ev.end || {};
    return {
      id: ev.id,
      summary: ev.summary || "(no title)",
      start: s.dateTime || s.date || null,
      end: e.dateTime || e.date || null,
      allDay: !s.dateTime && !!s.date,
      location: ev.location || "",
      hangoutLink: ev.hangoutLink || "",
      htmlLink: ev.htmlLink || "",
      status: ev.status || "confirmed",
      attendeeCount: Array.isArray(ev.attendees) ? ev.attendees.length : 0,
      updated: ev.updated || null,
      calendarId,
    };
  }

  /** Pull every page of one events.list query; returns { items, nextSyncToken }. */
  async _calendarPages(calendarId, baseParams) {
    let pageToken = null;
    let items = [];
    let nextSyncToken = null;
    for (let guard = 0; guard < PAGE_GUARD; guard++) {
      const params = Object.assign({}, baseParams);
      if (pageToken) params.pageToken = pageToken;
      const res = await this.calendar._calRequest("events", params, calendarId);
      if (Array.isArray(res.items)) items = items.concat(res.items);
      if (res.nextPageToken) {
        pageToken = res.nextPageToken;
        continue;
      }
      nextSyncToken = res.nextSyncToken || null;
      break;
    }
    return { items, nextSyncToken };
  }

  /**
   * Incremental calendar sync. Only fetches what changed since the last call.
   * @returns {{mode:string, added:number, updated:number, removed:number, total:number}}
   */
  async syncCalendar(opts = {}) {
    if (!this.calendar) throw new Error("syncCalendar: calendar connector required");
    const calendarId = opts.calendarId || "primary";
    const lookbackDays = opts.lookbackDays || 0;
    const maxResults = Math.min(opts.maxResults || 250, 250); // API hard cap
    const st = this._load();
    const key = "calendar:" + calendarId;
    const src = st.sources[key] || {};

    // These two params must stay identical between the initial and every incremental sync.
    const base = { singleEvents: "true", maxResults: String(maxResults) };

    let mode = src.syncToken ? "incremental" : "full";
    let result;

    try {
      if (mode === "incremental") {
        // syncToken must NOT be combined with timeMin/timeMax/q/orderBy/updatedMin.
        result = await this._calendarPages(calendarId, Object.assign({}, base, { syncToken: src.syncToken }));
      } else {
        const timeMin = new Date(this.now() - lookbackDays * DAY_MS).toISOString();
        result = await this._calendarPages(calendarId, Object.assign({}, base, { timeMin }));
      }
    } catch (e) {
      if (mode === "incremental" && isGoneError(e)) {
        // Token expired → cache for this calendar is stale → wipe and full resync.
        for (const id of Object.keys(st.events)) {
          if (st.events[id].calendarId === calendarId) delete st.events[id];
        }
        delete st.sources[key];
        const timeMin = new Date(this.now() - lookbackDays * DAY_MS).toISOString();
        result = await this._calendarPages(calendarId, Object.assign({}, base, { timeMin }));
        mode = "full-resync";
      } else {
        throw e;
      }
    }

    let added = 0;
    let updated = 0;
    let removed = 0;
    for (const ev of result.items) {
      if (!ev || !ev.id) continue;
      if (ev.status === "cancelled") {
        if (st.events[ev.id]) {
          delete st.events[ev.id];
          removed++;
        }
        continue;
      }
      if (st.events[ev.id]) updated++;
      else added++;
      st.events[ev.id] = this._compactEvent(ev, calendarId);
    }

    if (result.nextSyncToken) src.syncToken = result.nextSyncToken;
    src.lastSyncAt = this.now();
    src.mode = mode;
    st.sources[key] = src;
    this._prune(st);
    this._save();

    return { mode, added, updated, removed, total: Object.keys(st.events).length };
  }

  // ── drive ────────────────────────────────────────────────────────────────

  async syncDrive(opts = {}) {
    if (!this.drive) throw new Error("syncDrive: drive connector required");
    const pageSize = Math.min(opts.pageSize || 100, 1000);
    const st = this._load();
    const key = "drive:changes";
    const src = st.sources[key] || {};

    let pageToken = src.pageToken || null;
    let mode = "incremental";

    if (!pageToken) {
      const r = await this.drive._driveRequest("changes/startPageToken", {});
      pageToken = r.startPageToken;
      mode = "full";
    }

    let changes = [];
    let newToken = null;

    try {
      for (let guard = 0; guard < PAGE_GUARD; guard++) {
        const res = await this.drive._driveRequest("changes", {
          pageToken,
          pageSize: String(pageSize),
          includeRemoved: "true",
          fields:
            "nextPageToken,newStartPageToken,changes(fileId,removed,file(id,name,mimeType,modifiedTime,webViewLink,parents,size,trashed))",
        });
        if (Array.isArray(res.changes)) changes = changes.concat(res.changes);
        if (res.nextPageToken) {
          pageToken = res.nextPageToken;
          continue;
        }
        newToken = res.newStartPageToken || null;
        break;
      }
    } catch (e) {
      if (isGoneError(e)) {
        // Dead page token → re-seed from a fresh start token (full resync of the delta stream).
        const r = await this.drive._driveRequest("changes/startPageToken", {});
        pageToken = r.startPageToken;
        st.sources[key] = { pageToken, lastSyncAt: this.now(), mode: "full-resync" };
        this._save();
        return { mode: "full-resync", added: 0, updated: 0, removed: 0, total: Object.keys(st.files).length };
      }
      throw e;
    }

    let added = 0;
    let updated = 0;
    let removed = 0;
    for (const ch of changes) {
      const id = ch.fileId || (ch.file && ch.file.id);
      if (!id) continue;
      if (ch.removed || (ch.file && ch.file.trashed)) {
        if (st.files[id]) {
          delete st.files[id];
          removed++;
        }
        continue;
      }
      if (!ch.file) continue;
      if (st.files[id]) updated++;
      else added++;
      st.files[id] = {
        id,
        name: ch.file.name || "",
        mimeType: ch.file.mimeType || "",
        modifiedTime: ch.file.modifiedTime || null,
        webViewLink: ch.file.webViewLink || "",
        parents: Array.isArray(ch.file.parents) ? ch.file.parents : [],
        size: ch.file.size || null,
      };
    }

    src.pageToken = newToken || pageToken;
    src.lastSyncAt = this.now();
    src.mode = mode;
    st.sources[key] = src;
    this._prune(st);
    this._save();

    return { mode, added, updated, removed, total: Object.keys(st.files).length };
  }

  // ── cache reads (NO API call) ─────────────────────────────────────────────

  /** Events in the cache from `from` onwards (default: now − 1h, so running events show). */
  getUpcoming(opts = {}) {
    const st = this._load();
    const from = opts.from != null ? opts.from : this.now() - 60 * 60 * 1000;
    const withinHours = opts.withinHours || null;
    const until = withinHours ? from + withinHours * 60 * 60 * 1000 : null;
    const out = [];
    for (const ev of Object.values(st.events)) {
      const startMs = ev.start ? Date.parse(ev.start) : NaN;
      const endMs = ev.end ? Date.parse(ev.end) : startMs;
      if (!Number.isFinite(startMs)) continue;
      if (endMs < from) continue; // already finished
      if (until != null && startMs > until) continue;
      out.push(ev);
    }
    out.sort((a, b) => String(a.start || "").localeCompare(String(b.start || "")));
    return opts.limit ? out.slice(0, opts.limit) : out;
  }

  /** Fuzzy search over the cached file list (name only — no API call). */
  searchFiles(opts = {}) {
    const st = this._load();
    const q = String(opts.query || "").toLowerCase();
    const limit = opts.limit || 20;
    const out = [];
    for (const f of Object.values(st.files)) {
      if (
        q &&
        !String(f.name || "")
          .toLowerCase()
          .includes(q)
      )
        continue;
      out.push(f);
    }
    out.sort((a, b) => String(b.modifiedTime || "").localeCompare(String(a.modifiedTime || "")));
    return out.slice(0, limit);
  }

  getStats() {
    const st = this._load();
    return {
      events: Object.keys(st.events).length,
      files: Object.keys(st.files).length,
      sources: Object.keys(st.sources).map((k) => ({
        key: k,
        lastSyncAt: st.sources[k].lastSyncAt || null,
        mode: st.sources[k].mode || null,
        hasToken: !!(st.sources[k].syncToken || st.sources[k].pageToken),
      })),
    };
  }
}

module.exports = { CalendarDriveSync, isGoneError, STATE_FILE, MAX_EVENTS, MAX_FILES };
