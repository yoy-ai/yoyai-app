"use strict";
// url-cache-store.js — disk-backed LRU cache for fetched page content.
//
// WHY THIS EXISTS (2026-12-24, measured not assumed)
// -------------------------------------------------
// research-engine.js kept its URL cache in a module-level Map ONLY:
//   const _URL_CACHE = new Map();             // line 20
//   const _URL_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
//   const _URL_CACHE_MAX = 200;
// with FIFO eviction (Map insertion order) and ZERO persistence. Consequences:
//   1. Every app restart threw the entire cache away — the same URLs were
//      re-fetched from scratch, so a research run "forgot" it had already
//      read a page 20 minutes earlier. That is the "點解又唔記得做過" report.
//   2. 30 minutes is shorter than a working session. A page fetched before
//      lunch was cold by the afternoon.
//   3. FIFO is not LRU: a hot page read ten times was evicted on arrival
//      order while a cold page fetched once stayed.
//
// THIS OWNER FIXES ALL THREE:
//   - persists to <userData>/url-cache.json          (survives restart)
//   - TTL 24h                                        (one working day)
//   - true LRU (get() touches; eviction takes coldest)
//   - bounded TWICE: MAX_ENTRIES and a per-entry content cap
//   - a corrupt or absent file degrades to an empty cache — never throws
//
// CONTRACT — PATH SAFETY
// ----------------------
// The path derives ONLY from electron app.getPath("userData") or the explicit
// YOY_URL_CACHE_DIR test override. It never derives from message text, a tool
// argument, or a downloaded archive. All fs goes through the util owners
// (boundary-fs.js for probes/reads/mkdirp, atomic-write.js for the JSON write)
// so this file adds no security/detect-non-literal-fs-filename warnings and a
// crash mid-write cannot truncate the cache file (tmp + rename).

const path = require("node:path");
const fsb = require("./boundary-fs");
const { writeJsonAtomicSync } = require("./atomic-write");

const TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
const MAX_ENTRIES = 400;
const MAX_CONTENT_CHARS = 200000; // per-entry ceiling (~200 KB of markdown)
const SAVE_THROTTLE_MS = 3000; // coalesce bursts of set() into one write

const _map = new Map(); // url -> { content, ts } — insertion order IS the LRU order
let _loaded = false;
let _dirty = false;
let _saveTimer = null;
let _overriddenPath = null;
let _exitHookInstalled = false;
const _stats = { hits: 0, misses: 0, writes: 0, evictions: 0, loads: 0, loadErrors: 0, saveErrors: 0 };

/** Resolve the cache file path. null => memory-only (not inside Electron). */
function _resolvePath() {
  if (_overriddenPath) return _overriddenPath;
  const dir = process.env.YOY_URL_CACHE_DIR;
  if (dir && dir.trim()) return path.join(dir.trim(), "url-cache.json");
  try {
    const electron = require("electron");
    if (electron && electron.app && typeof electron.app.getPath === "function") {
      return path.join(electron.app.getPath("userData"), "url-cache.json");
    }
  } catch (e) {
    // Not running inside Electron (unit tests, CLI) — memory-only is correct here.
    return null;
  }
  return null;
}

function _loadOnce() {
  if (_loaded) return;
  _loaded = true;
  const p = _resolvePath();
  if (!p) return;

  let raw = null;
  try {
    if (!fsb.existsSync(p)) return;
    raw = fsb.readFileSync(p, "utf8");
  } catch (e) {
    _stats.loadErrors++;
    return;
  }
  if (!raw) return;

  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    // Corrupt cache file = empty cache, never a crash. Counter lets a report see it.
    _stats.loadErrors++;
    return;
  }
  const entries = parsed && typeof parsed.entries === "object" && parsed.entries ? parsed.entries : null;
  if (!entries) return;

  const now = Date.now();
  for (const url of Object.keys(entries)) {
    const ent = entries[url];
    if (!ent || typeof ent.content !== "string" || typeof ent.ts !== "number") continue;
    if (now - ent.ts >= TTL_MS) continue; // expired while we were away
    _map.set(url, { content: ent.content, ts: ent.ts });
  }
  _stats.loads++;
  _evict();
}

/** Insert/replace and move to the hot end of the Map. */
function _touch(url, entry) {
  _map.delete(url);
  _map.set(url, entry);
}

function _evict() {
  while (_map.size > MAX_ENTRIES) {
    const oldest = _map.keys().next().value;
    if (oldest === undefined) break;
    _map.delete(oldest);
    _stats.evictions++;
  }
}

/**
 * Read a cached page. Returns `{ content, ts }` or null.
 * A hit counts as a use, so the entry becomes the newest (LRU).
 */
function get(url) {
  _loadOnce();
  if (!url || typeof url !== "string") return null;
  const hit = _map.get(url);
  if (!hit) {
    _stats.misses++;
    return null;
  }
  if (Date.now() - hit.ts >= TTL_MS) {
    _map.delete(url);
    _stats.misses++;
    return null;
  }
  _touch(url, hit);
  _stats.hits++;
  return hit;
}

/** Store a fetched page. Content is clipped to MAX_CONTENT_CHARS. */
function set(url, content) {
  _loadOnce();
  if (!url || typeof url !== "string") return false;
  if (typeof content !== "string" || content.length === 0) return false;
  const clipped = content.length > MAX_CONTENT_CHARS ? content.slice(0, MAX_CONTENT_CHARS) : content;
  _touch(url, { content: clipped, ts: Date.now() });
  _evict();
  _stats.writes++;
  _scheduleSave();
  return true;
}

function _serialize() {
  const now = Date.now();
  const entries = {};
  for (const [url, ent] of _map) {
    if (now - ent.ts >= TTL_MS) continue; // never persist what is already dead
    entries[url] = { content: ent.content, ts: ent.ts };
  }
  return { version: 1, savedAt: now, ttlMs: TTL_MS, entries };
}

/** Write the cache to disk now. Returns true on success. */
function flush() {
  if (!_dirty) return false;
  const p = _resolvePath();
  if (!p) {
    _dirty = false;
    return false; // memory-only mode — nothing to persist
  }
  let ok = false;
  try {
    fsb.mkdirp(path.dirname(p));
    writeJsonAtomicSync(p, _serialize(), 0); // compact JSON — this file can be MBs
    ok = true;
  } catch (e) {
    _stats.saveErrors++;
    ok = false;
  }
  _dirty = false;
  return ok;
}

function _scheduleSave() {
  _dirty = true;
  if (_saveTimer) return;
  _saveTimer = setTimeout(() => {
    _saveTimer = null;
    flush();
  }, SAVE_THROTTLE_MS);
  if (typeof _saveTimer.unref === "function") _saveTimer.unref(); // must not hold the loop open
  if (!_exitHookInstalled) {
    _exitHookInstalled = true;
    process.once("exit", () => {
      try {
        flush();
      } catch (e) {
        _stats.saveErrors++;
      }
    });
  }
}

function stats() {
  return Object.assign({ size: _map.size, ttlMs: TTL_MS, maxEntries: MAX_ENTRIES }, _stats);
}

function clear() {
  _map.clear();
  _dirty = true;
  return true;
}

/** Test seam: point the store at an explicit file (null restores default). */
function __setPathForTests(p) {
  _overriddenPath = p || null;
  _loaded = false;
  _map.clear();
  _dirty = false;
  for (const k of Object.keys(_stats)) _stats[k] = 0;
}

module.exports = {
  get,
  set,
  flush,
  stats,
  clear,
  __setPathForTests,
  TTL_MS,
  MAX_ENTRIES,
  MAX_CONTENT_CHARS,
};
