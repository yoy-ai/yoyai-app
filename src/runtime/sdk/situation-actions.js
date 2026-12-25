"use strict";
/**
 * Situation Actions — the WRITE side of the user-situation registry.
 *
 * WHY [Boss directive 2026-12-22]: the registry could tell the model WHO the
 * user is and WHAT is connected — but not WHAT WE ALREADY DID for them.
 * Every session started blind: it re-asked for a password we already had,
 * re-visited a site we already configured, re-offered a fix we already
 * applied. A read-only registry can never fix that; someone has to WRITE.
 *
 * So this module is the bounded, self-expiring ledger of completed work:
 *   • record()  — append/coalesce one thing we did (site + what + outcome)
 *   • list()    — prune-expired read (also persists the prune)
 *   • render()  — the prompt block the registry injects (RECENT ACTIONS)
 *
 * BOUNDED BY DESIGN (no file mountain):
 *   • every entry expires (TTL_DAYS, default 14) → stale work drops itself
 *   • MAX_ENTRIES cap (40) → oldest-lastSeen evicted first
 *   • repeated work on the same key COALES CES (count++, lastSeen refreshed)
 *     instead of appending a duplicate line
 *
 * Never throws: every disk op is try/catch'd and fails open to an empty list.
 */

const fs = require("fs");
const path = require("path");

const TTL_DAYS = 14;
const MAX_ENTRIES = 40;
const MAX_SUMMARY = 160;
const MAX_RENDERED = 20;
const FILE_NAME = "user-situation-actions.json";

function _dataDir() {
  try {
    const paths = require("../paths");
    if (paths && typeof paths.getDataDir === "function") return paths.getDataDir() || null;
  } catch (e) {
    console.debug("[situation-actions] dataDir skipped:", (e && e.message) || e); // fail-open
  }
  return null;
}

function _file() {
  const dir = _dataDir();
  if (!dir) return null;
  return path.join(dir, FILE_NAME);
}

function _load() {
  try {
    const file = _file();
    if (!file || !fs.existsSync(file)) return [];
    const raw = fs.readFileSync(file, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => x && typeof x === "object") : [];
  } catch (e) {
    console.debug("[situation-actions] load skipped:", (e && e.message) || e); // fail-open
    return [];
  }
}

function _save(list) {
  try {
    const file = _file();
    if (!file) return false;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + "." + process.pid + "." + Date.now() + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2), "utf8");
    fs.renameSync(tmp, file);
    return true;
  } catch (e) {
    console.debug("[situation-actions] save skipped:", (e && e.message) || e); // fail-open
    return false;
  }
}

function _key(entry) {
  return [entry.type || "action", entry.site || "", entry.summary || ""]
    .join("|")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Drop expired entries, then evict oldest-lastSeen until under the cap. */
function _prune(list, now) {
  const alive = (list || []).filter((e) => e && (typeof e.expiresAt !== "number" || e.expiresAt > now));
  if (alive.length <= MAX_ENTRIES) return alive;
  return alive.sort((a, b) => (b.lastSeen || b.at || 0) - (a.lastSeen || a.at || 0)).slice(0, MAX_ENTRIES);
}

/**
 * Record one completed action for this user.
 * @param {{type?:string, site?:string, account?:string, summary:string,
 *          outcome?:string, ttlDays?:number}} entry
 * @returns {object|null} the stored entry (null when the write failed)
 */

/** Cross-process lock around the read-modify-write (two writers used to lose entries). */
const LOCK_STALE_MS = 10000;

function _sleepMs(ms) {
  try {
    const sab = new SharedArrayBuffer(4);
    Atomics.wait(new Int32Array(sab), 0, 0, ms);
    return;
  } catch (e) {
    console.debug("[situation-actions] Atomics.wait unavailable:", (e && e.message) || e); // spin instead
  }
  const end = Date.now() + ms;
  while (Date.now() < end) {
    /* short spin — ms is tiny (20) */
  }
}

function _withLock(fn) {
  const file = _file();
  if (!file) return fn();
  const lock = file + ".lock";
  let fd = null;
  for (let i = 0; i < 25; i++) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fd = fs.openSync(lock, "wx");
      break;
    } catch (e) {
      if (e && e.code === "EEXIST") {
        try {
          const st = fs.statSync(lock);
          if (Date.now() - st.mtimeMs > LOCK_STALE_MS) fs.unlinkSync(lock);
        } catch (e2) {
          console.debug("[situation-actions] stale-lock check skipped:", (e2 && e2.message) || e2); // fail-open
        }
        _sleepMs(20);
        continue;
      }
      console.debug("[situation-actions] lock skipped:", (e && e.message) || e); // fail-open
      return fn();
    }
  }
  try {
    return fn();
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch (e) {
        console.debug("[situation-actions] lock close skipped:", (e && e.message) || e); // fail-open
      }
    }
    try {
      fs.unlinkSync(lock);
    } catch (e) {
      console.debug("[situation-actions] lock release skipped:", (e && e.message) || e); // fail-open
    }
  }
}

function record(entry) {
  return _withLock(() => _recordUnlocked(entry));
}

function _recordUnlocked(entry) {
  try {
    if (!entry || !entry.summary || typeof entry.summary !== "string") return null;
    const now = Date.now();
    const ttlDays = Number.isFinite(entry.ttlDays) && entry.ttlDays > 0 ? entry.ttlDays : TTL_DAYS;
    const clean = {
      type: String(entry.type || "action").slice(0, 40),
      site: entry.site ? String(entry.site).slice(0, 120) : "",
      account: entry.account ? String(entry.account).slice(0, 120) : "",
      summary: entry.summary.slice(0, MAX_SUMMARY),
      outcome: String(entry.outcome || "ok").slice(0, 20),
    };
    const key = _key(clean);
    const list = _prune(_load(), now);
    const hit = list.find((e) => e.key === key);
    if (hit) {
      hit.lastSeen = now;
      hit.count = (hit.count || 1) + 1;
      hit.outcome = clean.outcome;
      hit.expiresAt = now + ttlDays * 86400000;
      _save(list);
      return hit;
    }
    const fresh = Object.assign({ key, at: now, lastSeen: now, count: 1 }, clean, {
      expiresAt: now + ttlDays * 86400000,
    });
    list.push(fresh);
    const bounded = _prune(list, now);
    _save(bounded);
    return fresh;
  } catch (e) {
    console.debug("[situation-actions] record skipped:", (e && e.message) || e); // fail-open
    return null;
  }
}

/** Live read: pruned list (persists the prune so the file shrinks too). */
function list() {
  try {
    const now = Date.now();
    const all = _load();
    const alive = _prune(all, now);
    if (alive.length !== all.length) _save(alive);
    return alive.sort((a, b) => (b.lastSeen || b.at || 0) - (a.lastSeen || a.at || 0));
  } catch (e) {
    console.debug("[situation-actions] list skipped:", (e && e.message) || e); // fail-open
    return [];
  }
}

function _ago(ts, now) {
  const mins = Math.max(0, Math.round((now - ts) / 60000));
  if (mins < 60) return mins <= 1 ? "just now" : mins + "m ago";
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return hrs + "h ago";
  return Math.round(hrs / 24) + "d ago";
}

/** The prompt block. Empty string when there is nothing to show. */
function render() {
  try {
    const rows = list();
    if (!rows.length) return "";
    const now = Date.now();
    const lines = rows.slice(0, MAX_RENDERED).map((r) => {
      const site = r.site ? r.site + (r.account ? " (" + r.account + ")" : "") + " — " : "";
      const again = r.count > 1 ? " ×" + r.count : "";
      return "• [" + _ago(r.lastSeen || r.at || now, now) + "] " + site + r.summary + " [" + r.outcome + "]" + again;
    });
    return (
      "## RECENT ACTIONS — work you ALREADY did for this user\n" +
      "Do NOT redo these, and do NOT re-ask for access you already used here. " +
      "If something below is now wrong, say what changed instead of starting over.\n" +
      lines.join("\n") +
      "\nAFTER you finish any task for this user, record it: call situation_record " +
      "(site · what you did · outcome). Work that is not recorded is forgotten next session.\n"
    );
  } catch (e) {
    console.debug("[situation-actions] render skipped:", (e && e.message) || e); // fail-open
    return "";
  }
}

/** Clear the ledger — tests and explicit user reset only. */
function clear() {
  try {
    const file = _file();
    if (file && fs.existsSync(file)) fs.unlinkSync(file);
    return true;
  } catch (e) {
    console.debug("[situation-actions] clear skipped:", (e && e.message) || e); // fail-open
    return false;
  }
}

module.exports = {
  record,
  list,
  render,
  clear,
  TTL_DAYS,
  MAX_ENTRIES,
  MAX_SUMMARY,
  MAX_RENDERED,
  FILE_NAME,
};
