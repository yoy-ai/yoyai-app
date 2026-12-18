"use strict";
/**
 * archive-dedup-index.js — O(new) dedup sidecar for history-projection.appendToArchive.
 *
 * MEASURED PROBLEM (2026-11-27, live fleet): appendToArchive re-read and re-parsed
 * the ENTIRE archive.jsonl on every turn to build the dedup hash set. The design
 * assumed "~1.7MB per topic"; reality is 25.9MB (Ivan) / 33.2MB (Jason) and growing,
 * costing 56–64ms of main-process time per turn, linear in archive size.
 *
 * THE SIDECAR
 * -----------
 *   archive.hidx.jsonl      append-only, one 40-char sha1 per line (record hashes)
 *   archive.hidx.meta.json  { v, offset, records, hidxLines, clean }
 *     offset    byte size of archive.jsonl as of the last clean append
 *     records   parsed record lines in archive.jsonl
 *     hidxLines hash lines in archive.hidx.jsonl (== records that carry a hash)
 *     clean     last append ended with a newline (no torn tail to repair)
 *
 * SAFETY (asserted by tests, not assumed)
 * ---------------------------------------
 * 1. archive.jsonl stays the single source of truth; the sidecar is DERIVED. Any
 *    disagreement — byte size != offset, hash-line count mismatch, a torn/garbage
 *    hash line, missing sidecar, missing meta — falls back to the exact legacy
 *    full-file scan and REPAIRS the sidecar from what it read. Drift can only cost
 *    one slow append, never a wrong skip.
 * 2. A false "already archived" skip needs an identical (role, ts, text) triple.
 *    Genuinely new live messages carry fresh Date.now() timestamps, so they cannot
 *    collide with an archived record's hash — the same invariant the legacy
 *    full-read dedup relies on. The index changes lookup SPEED, not membership.
 * 3. Sidecar writes happen AFTER the archive append and are best-effort: a failed
 *    sidecar write leaves offset != size on the next call, which forces a rebuild.
 *    The archive append itself never fails because of index bookkeeping.
 * 4. YOY_ARCHIVE_DEDUP_INDEX=off restores the legacy full-read path byte-for-byte
 *    (same scan, same boundary repair, same fail-open semantics); sidecar files
 *    are then ignored, never deleted.
 *
 * The in-memory LRU cache (per archive path) makes the steady-state append
 * O(new records): one statSync per turn, zero file reads.
 *
 * Every catch in this module increments a named problem counter (W50 discipline:
 * fail-open, counted, never silent).
 */

const fs = require("fs");
const path = require("path");
const { writeFileAtomicSync } = require("../util/atomic-write");

const HIDX_FILE = "archive.hidx.jsonl";
const META_FILE = "archive.hidx.meta.json";
const TAG = "archive-dedup-index";
const CACHE_MAX = 16; // topics; a fleet agent actively rotates far fewer
// Drift insurance: an in-place same-size rewrite of archive.jsonl is invisible to
// the offset check (and to the line count). Nothing in this codebase rewrites the
// archive in place (append-only contract), but one forced full rescan per 256
// appends bounds even that pathological class to a single stale window.
const FORCE_RESCAN_INTERVAL = 256;
const HASH_RE = /^[0-9a-f]{40}$/;

/** Feature flag. Default ON. off/0/false/no disables the fast path (legacy scan still runs, sidecars ignored). */
function enabled() {
  const v = String(process.env.YOY_ARCHIVE_DEDUP_INDEX || "")
    .trim()
    .toLowerCase();
  if (v === "off" || v === "0" || v === "false" || v === "no") return false;
  return true;
}

// ── observability: warn-once trail + problem counters (never silent) ──
const _stats = {
  fastAppends: 0,
  rebuilds: 0,
  flagOff: 0,
  statFailures: 0,
  metaReadFailures: 0,
  hidxReadFailures: 0,
  corruptLinesSkipped: 0,
  archiveReadFailures: 0,
  warnTrailFailures: 0,
  sidecarWriteFailures: 0,
};
let _warned = false;
function _warn(msg) {
  if (_warned) return;
  _warned = true;
  try {
    console.warn("[" + TAG + "] " + msg);
  } catch (_e) {
    _stats.warnTrailFailures += 1; // the trail itself must never throw into a turn
  }
}

// ── in-memory LRU: archivePath -> { seen:Set, offset, records, hidxLines } ──
const _cache = new Map();
function _cacheGet(file) {
  const hit = _cache.get(file);
  if (hit) {
    _cache.delete(file);
    _cache.set(file, hit); // refresh recency
  }
  return hit;
}
function _cachePut(file, entry) {
  _cache.delete(file);
  _cache.set(file, entry);
  while (_cache.size > CACHE_MAX) {
    _cache.delete(_cache.keys().next().value);
  }
}
function _cacheDrop(file) {
  _cache.delete(file);
}

function _statSize(file) {
  try {
    return fs.statSync(file).size;
  } catch (_e) {
    _stats.statFailures += 1; // missing or unstatable — caller treats as "no archive yet"
    return -1;
  }
}

function _hidxPath(archiveFile) {
  return path.join(path.dirname(archiveFile), HIDX_FILE);
}
function _metaPath(archiveFile) {
  return path.join(path.dirname(archiveFile), META_FILE);
}

/** Strict hash-log parse: any malformed line => null (caller rebuilds). */
function _parseHidx(raw) {
  const set = new Set();
  let lines = 0;
  for (const line of raw.split("\n")) {
    if (!line) continue;
    if (!HASH_RE.test(line)) return null;
    set.add(line);
    lines += 1;
  }
  return { set, lines };
}

function _readMeta(archiveFile) {
  try {
    const o = JSON.parse(fs.readFileSync(_metaPath(archiveFile), "utf8"));
    if (o && typeof o.offset === "number" && typeof o.records === "number" && typeof o.hidxLines === "number") {
      return o;
    }
    return null;
  } catch (_e) {
    _stats.metaReadFailures += 1; // missing/corrupt meta — rebuild path decides
    return null;
  }
}

/** Atomic small-file write, best-effort. Returns true on success.
 *
 * [2026-11-29] Routed through the atomic-write owner. The previous hand-rolled
 * `metaFile + ".tmp"` / `hidx + ".tmp"` pair used a FIXED temp name: two appends
 * racing on the same topic (or a crash mid-write) could interleave into a torn
 * sidecar. w1116 tmp-owner-ratchet caught it on main at 9be5b2153 — this is the
 * fix, not a baseline entry (BASELINE only shrinks). */
function _writeMeta(archiveFile, meta) {
  const metaFile = _metaPath(archiveFile);
  try {
    fs.mkdirSync(path.dirname(metaFile), { recursive: true });
    writeFileAtomicSync(metaFile, JSON.stringify(meta, null, 2) + "\n", "utf8");
    return true;
  } catch (e) {
    _stats.sidecarWriteFailures += 1;
    _warn("meta write failed (" + e.message + ") — index will rebuild on the next append");
    return false;
  }
}

/**
 * The LEGACY scan, verbatim semantics from the pre-index appendToArchive:
 * full read of archive.jsonl, tolerate torn lines (they cannot stop the append),
 * hash set from o.hash where present, boundary = "\n" iff the file exists and
 * does not end with a newline (torn-tail repair).
 */
function legacyScan(archiveFile) {
  const seen = new Set();
  let existingLines = 0;
  let boundary = "";
  let prevText = "";
  try {
    if (fs.existsSync(archiveFile)) {
      prevText = fs.readFileSync(archiveFile, "utf8");
      for (const line of prevText.split("\n")) {
        if (!line.trim()) continue;
        existingLines += 1;
        try {
          const o = JSON.parse(line);
          if (o && o.hash) seen.add(o.hash);
        } catch (_e) {
          _stats.corruptLinesSkipped += 1; // a torn last line must never stop the append
        }
      }
      if (prevText && !prevText.endsWith("\n")) boundary = "\n";
    }
  } catch (_e) {
    // unreadable archive: warn ONCE (module-tagged, file-named) and fall through
    // to rebuild-from-batch — fail-open, exactly the legacy contract.
    _stats.archiveReadFailures += 1;
    _warn("archive unreadable (" + archiveFile + ") — rebuilding from this batch; older turns remain on disk");
  }
  return { seen, existingLines, boundary };
}

/** Rebuild the sidecar from a scan result. Best-effort; returns true if persisted. */
function _repairSidecar(archiveFile, scan) {
  const size = _statSize(archiveFile);
  const hashes = [...scan.seen];
  try {
    fs.mkdirSync(path.dirname(archiveFile), { recursive: true });
    const hidx = _hidxPath(archiveFile);
    // [2026-11-29] same fix as _writeMeta — no fixed-name temp path (w1116 ratchet).
    writeFileAtomicSync(hidx, hashes.join("\n") + (hashes.length ? "\n" : ""), "utf8");
  } catch (e) {
    _stats.sidecarWriteFailures += 1;
    _warn("hidx rewrite failed (" + e.message + ") — index will rebuild on the next append");
    return false;
  }
  _writeMeta(archiveFile, {
    v: 1,
    offset: size < 0 ? 0 : size,
    records: scan.existingLines,
    hidxLines: hashes.length,
    clean: scan.boundary === "",
  });
  return true;
}

/**
 * Resolve the dedup set for an append. Order of attempts:
 *   1. in-memory cache entry still matching the file size (zero reads)
 *   2. meta + hidx sidecar consistent with the file size (one slim read)
 *   3. full legacy scan + sidecar repair (self-healing; the pre-2026-11-27 path)
 *
 * @returns {{ seen:Set, existingLines:number, boundary:string, __ctx:(object|null) }}
 *   __ctx is opaque state for endAppend(); null when the flag is off (bookkeeping skipped).
 */
function beginAppend(archiveFile) {
  if (!enabled()) {
    _stats.flagOff += 1;
    const scan = legacyScan(archiveFile);
    return { seen: scan.seen, existingLines: scan.existingLines, boundary: scan.boundary, __ctx: null };
  }

  const size = _statSize(archiveFile);
  const effectiveSize = size < 0 ? 0 : size;

  // 0. fresh topic: nothing on disk at all — nothing to dedup against, no scan.
  //    (A missing archive WITH sidecars left behind is drift, handled by the
  //    rebuild path below: the archive is the truth, so the stale sidecar is
  //    rewritten empty, never trusted.)
  if (effectiveSize === 0 && !fs.existsSync(_hidxPath(archiveFile)) && !fs.existsSync(_metaPath(archiveFile))) {
    const seen = new Set();
    _stats.fastAppends += 1;
    return { seen, existingLines: 0, boundary: "", __ctx: { seen, offset: 0, records: 0, hidxLines: 0, appends: 0 } };
  }

  // 1. hot cache (with the periodic forced-rescan drift bound)
  const cached = _cacheGet(archiveFile);
  if (cached && cached.offset === effectiveSize && (cached.appends || 0) < FORCE_RESCAN_INTERVAL) {
    _stats.fastAppends += 1;
    return {
      seen: cached.seen,
      existingLines: cached.records,
      boundary: "",
      __ctx: {
        seen: cached.seen,
        offset: effectiveSize,
        records: cached.records,
        hidxLines: cached.hidxLines,
        appends: cached.appends || 0,
      },
    };
  }

  // 2. sidecar
  const meta = _readMeta(archiveFile);
  if (meta && meta.offset === effectiveSize && meta.clean) {
    try {
      const raw = fs.readFileSync(_hidxPath(archiveFile), "utf8");
      const parsed = _parseHidx(raw);
      if (parsed && parsed.lines === meta.hidxLines) {
        const entry = {
          seen: parsed.set,
          offset: effectiveSize,
          records: meta.records,
          hidxLines: parsed.lines,
          appends: 0,
        };
        _cachePut(archiveFile, entry);
        _stats.fastAppends += 1;
        return {
          seen: entry.seen,
          existingLines: entry.records,
          boundary: "",
          __ctx: {
            seen: entry.seen,
            offset: effectiveSize,
            records: entry.records,
            hidxLines: entry.hidxLines,
            appends: 0,
          },
        };
      }
    } catch (_e) {
      _stats.hidxReadFailures += 1; // missing/unreadable hidx — fall through to rebuild
    }
  }

  // 3. full scan + repair (self-heal; also the one-time upgrade for pre-index archives)
  const scan = legacyScan(archiveFile);
  _stats.rebuilds += 1;
  _repairSidecar(archiveFile, scan);
  const entry = {
    seen: scan.seen,
    offset: effectiveSize,
    records: scan.existingLines,
    hidxLines: scan.seen.size,
    appends: 0,
  };
  _cachePut(archiveFile, entry);
  return {
    seen: scan.seen,
    existingLines: scan.existingLines,
    boundary: scan.boundary,
    __ctx: {
      seen: scan.seen,
      offset: effectiveSize,
      records: scan.existingLines,
      hidxLines: scan.seen.size,
      appends: 0,
    },
  };
}

/**
 * Post-append bookkeeping. Best-effort and never throws: the archive write has
 * already succeeded, so the worst case is a stale sidecar, which the next
 * beginAppend detects (size mismatch) and rebuilds.
 *
 * @param {string} archiveFile
 * @param {object} ctx          the __ctx from beginAppend
 * @param {string[]} newHashes  hashes of the records just appended
 */
function endAppend(archiveFile, ctx, newHashes) {
  if (!ctx || !enabled()) return;
  const appended = Array.isArray(newHashes) ? newHashes.length : 0;
  try {
    if (appended > 0) {
      const hidx = _hidxPath(archiveFile);
      fs.mkdirSync(path.dirname(hidx), { recursive: true });
      fs.appendFileSync(hidx, newHashes.join("\n") + "\n", "utf8");
    }
    const size = _statSize(archiveFile);
    const offset = size < 0 ? ctx.offset : size;
    const ok = _writeMeta(archiveFile, {
      v: 1,
      offset,
      records: ctx.records + appended,
      hidxLines: ctx.hidxLines + appended,
      clean: true,
    });
    if (ok) {
      _cachePut(archiveFile, {
        seen: ctx.seen,
        offset,
        records: ctx.records + appended,
        hidxLines: ctx.hidxLines + appended,
        appends: (ctx.appends || 0) + 1,
      });
    } else {
      _cacheDrop(archiveFile);
    }
  } catch (e) {
    _stats.sidecarWriteFailures += 1;
    _warn("sidecar update failed (" + e.message + ") — index will rebuild on the next append");
    _cacheDrop(archiveFile);
  }
}

/** Test/telemetry accessor. */
function __stats() {
  return { ..._stats, cacheEntries: _cache.size };
}

/** Test hook: drop all in-memory state (between test cases). */
function __reset() {
  _cache.clear();
  _stats.fastAppends = 0;
  _stats.rebuilds = 0;
  _stats.flagOff = 0;
  _stats.statFailures = 0;
  _stats.metaReadFailures = 0;
  _stats.hidxReadFailures = 0;
  _stats.corruptLinesSkipped = 0;
  _stats.archiveReadFailures = 0;
  _stats.warnTrailFailures = 0;
  _stats.sidecarWriteFailures = 0;
  _warned = false;
}

module.exports = {
  enabled,
  beginAppend,
  endAppend,
  legacyScan,
  __stats,
  __reset,
  HIDX_FILE,
  META_FILE,
};
