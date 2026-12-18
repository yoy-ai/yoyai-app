/**
 * U3 (2026-11-06 AME Image-UX): image cache hygiene.
 *
 * The local download cache (~/YOY/.img-cache) grows without bound — every
 * delivered image is persisted there forever (2026-10-11 Cloudflare-hotlink
 * fix made it a persistent local cache). Boss directive: cap it.
 *
 * Policy (MISSION U3):
 *   - if cache exceeds  MAX_FILES (200)  or  MAX_BYTES (150 MB),
 *     evict oldest-mtime files first until back under both caps.
 *   - NEVER delete a file created today (local midnight boundary):
 *     it may be freshly referenced by a just-delivered chat reply or DOCX
 *     report. Over-cap + all-today cache = sweep deletes nothing (safe no-op).
 *   - every eviction batch is logged, listing exactly what was deleted,
 *     to cache-hygiene-YYYY-MM-DD.log in the image-ux log dir (same dir the
 *     U2 zero-image telemetry uses).
 *
 * This module never creates the cache dir and never throws: a hygiene sweep
 * is best-effort side work on the image-delivery hot path.
 */

const fs = require("fs");
const path = require("path");

const DEFAULTS = {
  MAX_FILES: 200,
  MAX_BYTES: 150 * 1024 * 1024, // 150 MB
};

function defaultCacheDir() {
  return path.join(process.env.HOME || "/tmp", "YOY", ".img-cache");
}

function defaultLogDir() {
  return (function () {
    if (process.env.YOY_IMAGE_UX_LOG_DIR) return process.env.YOY_IMAGE_UX_LOG_DIR;
    // Per-user location, never a hard-coded workstation path. Priority:
    // $YOY_DATA_ROOT (set by main.js on HQ builds) → the OS temp dir.
    const root = process.env.YOY_DATA_ROOT || require("os").tmpdir();
    return require("path").join(root, "logs", "image-ux");
  })();
}

// Local midnight of "now" — files with mtime >= this are today's and protected.
function _startOfLocalDay(now = Date.now()) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

function _dailyLogFile(logDir, now) {
  const d = new Date(now);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return path.join(logDir, `cache-hygiene-${y}-${m}-${day}.log`);
}

function _mb(bytes) {
  return (bytes / (1024 * 1024)).toFixed(2) + "MB";
}

// Single owner of the statFailures warn — previously hand-copied at two sites
// (empty-dir early return + tail surfacing), so one copy could drift.
function _warnStatFailures(result, cacheDir) {
  if (!result.statFailures) return;
  console.warn(
    `[cache-hygiene] warn: ${result.statFailures} file(s) unreadable during scan (excluded from totals) — dir=${cacheDir}`,
  );
}

// Scan owner: readdir + per-file stat, counting statFailures on result.
// Returns null for a missing/unreadable dir (nothing to clean), else the files.
function _scanFiles(cacheDir, result) {
  let entries;
  try {
    entries = fs.readdirSync(cacheDir, { withFileTypes: true });
  } catch {
    return null; // missing/unreadable cache dir → nothing to clean
  }
  const files = [];
  for (const e of entries) {
    if (!e.isFile()) continue;
    const p = path.join(cacheDir, e.name);
    let st;
    try {
      st = fs.statSync(p);
    } catch {
      result.statFailures++;
      continue;
    }
    result.scanned++;
    result.totalFiles++;
    result.totalBytes += st.size;
    files.push({ path: p, name: e.name, mtime: st.mtimeMs, size: st.size });
  }
  return files;
}

// Eviction owner: oldest-mtime first until under both caps; today's files are
// untouchable. Post-eviction totals are DERIVED by the caller from result
// (totalFiles - deleted.length / totalBytes - freedBytes) — no parallel
// bookkeeping handed back.
function _evictOverCap(files, maxFiles, maxBytes, minKeepMtime, result) {
  let fileCount = result.totalFiles;
  let bytes = result.totalBytes;
  files.sort((a, b) => a.mtime - b.mtime); // oldest first
  for (const f of files) {
    if (fileCount <= maxFiles && bytes <= maxBytes) break;
    if (f.mtime >= minKeepMtime) {
      result.protected++;
      continue; // today's files are untouchable, even over cap
    }
    try {
      fs.unlinkSync(f.path);
      fileCount--;
      bytes -= f.size;
      result.freedBytes += f.size;
      result.deleted.push(f.path);
    } catch {
      result.deleteFailures++;
      // unreadable/already-gone file: skip, keep sweeping
    }
  }
}

/**
 * Sweep the cache dir. Options override caps/dir/logDir/time (test seams).
 * Returns { scanned, totalFiles, totalBytes, freedBytes, deleted[], protected, error }.
 * Bible §5 (2026-11-09): every failure family answers on the result and warns
 * exactly once — counters live on result (single owner), warns fire after the
 * loops, and a hygiene sweep never throws.
 */
function sweep(cacheDir, opts = {}) {
  const maxFiles = opts.maxFiles != null ? opts.maxFiles : DEFAULTS.MAX_FILES;
  const maxBytes = opts.maxBytes != null ? opts.maxBytes : DEFAULTS.MAX_BYTES;
  const now = opts.now || Date.now();
  const minKeepMtime = opts.minKeepMtime != null ? opts.minKeepMtime : _startOfLocalDay(now);
  const logDir = opts.logDir !== undefined ? opts.logDir : defaultLogDir();

  const result = {
    scanned: 0,
    totalFiles: 0,
    totalBytes: 0,
    freedBytes: 0,
    deleted: [],
    protected: 0,
    statFailures: 0,
    deleteFailures: 0,
    logFailures: 0,
    error: null,
  };

  try {
    const files = _scanFiles(cacheDir, result);
    if (!files || !files.length) {
      // [AME 2026-11-09] edge: empty or all-stat-fail dir — the tail surfacing
      // below never runs past this return, so warn via the same single owner.
      _warnStatFailures(result, cacheDir);
      return result;
    }
    _evictOverCap(files, maxFiles, maxBytes, minKeepMtime, result);
    if (result.deleted.length && logDir) {
      try {
        if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
        const lines = [
          `${new Date(now).toISOString()} | cache-sweep | over=${result.totalFiles > maxFiles ? "files" : "bytes"} start=${result.totalFiles}f/${_mb(result.totalBytes)} deleted=${result.deleted.length} freed=${_mb(result.freedBytes)} kept=${result.totalFiles - result.deleted.length}f/${_mb(result.totalBytes - result.freedBytes)} protectedToday=${result.protected}`,
          ...result.deleted.map((p) => `  deleted: ${p}`),
        ];
        fs.appendFileSync(_dailyLogFile(logDir, now), lines.join("\n") + "\n");
      } catch {
        result.logFailures++;
        // logging must never break the sweep — surfaced below
      }
    }
    if (result.deleteFailures) {
      console.warn(
        `[cache-hygiene] warn: ${result.deleteFailures} over-cap file(s) could not be deleted (kept over cap) — dir=${cacheDir}`,
      );
    }
    if (result.logFailures) {
      console.warn(
        `[cache-hygiene] warn: eviction happened but the daily log could not be written (${result.logFailures} attempt) — dir=${logDir}`,
      );
    }
    _warnStatFailures(result, cacheDir);
  } catch (err) {
    result.error = err && err.message;
    console.warn(`[cache-hygiene] warn: sweep failed — ${result.error} dir=${cacheDir}`);
  }
  return result;
}

module.exports = { sweep, _startOfLocalDay, DEFAULTS, defaultCacheDir };
