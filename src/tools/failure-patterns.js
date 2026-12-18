/**
 * failure-patterns.js — YOY Failure Pattern Memory (P3a — Experience Graph Layer 1)
 *
 * WHY: The existing failure-log.jsonl is write-only engineering data (capped at
 * 200 entries, trimmed oldest-first, never read by the agent). UI-Mem (2026-02)
 * showed failure memories are as valuable as success memories — but only if the
 * agent can RETRIEVE them before repeating the same mistake.
 *
 * WHAT: Aggregates raw failure packets into persistent, deduplicated patterns:
 *   - signature = toolName + normalized error fingerprint (paths/digits/quotes stripped)
 *   - count / firstSeen / lastSeen / lastArgs / lastError
 *   - recovered=true when the SAME tool+arg-shape later succeeds → the most
 *     valuable pattern ("this exact approach failed, but was eventually solved")
 *
 * HOW IT'S WIRED:
 *   tool-telemetry.captureFailurePacket() → ingestPacket()   (on every failure)
 *   tool-executor.executeTool() success     → markRecovered() (on every success)
 *   LLM tool `search_failures`             → search()       (before risky calls)
 *
 * Storage: <dataDir>/system/failure-patterns.json — independent of the 200-entry
 * JSONL cap, so long-term patterns survive log trimming.
 */

"use strict";

const fs = require("fs");
const path = require("path");
const util = require("util");
const logger = require("../runtime/logger.js");
const { getPath, getDataDir } = require("../runtime/paths.js");
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write.js");

// ── Path resolution (same lazy pattern as tool-telemetry.js) ───────────────
function _dataDir() {
  if (process.env.YOY_DATA_DIR) return process.env.YOY_DATA_DIR;
  try {
    return require("electron").app.getPath("userData");
  } catch (_) {
    return getDataDir();
  }
}
const PATTERNS_FILE = () => getPath("failurePatterns", _dataDir());

// ── In-memory store ────────────────────────────────────────────────────────
let _store = null; // { patterns: [], stats: { totalIngested, totalRecovered } }
let _saveTimer = null;
// [Lane B b37] learning-store visibility: corrupt-store resets are counted + warned once
let _corruptLoadCount = 0;

const MAX_PATTERNS = 500; // hard cap — oldest, lowest-count patterns evicted first

// ── Lane B §5 — store-load surfacing (2026-11-09) ──────────────────────────
// Fail-open contract UNCHANGED: _load() still returns a fresh empty store on
// any read/parse failure and never throws; backfill() still skips bad lines
// and reports them in its return payload. The only change: a CORRUPT or
// unreadable (non-ENOENT) patterns file — which silently discards the agent's
// entire failure memory — now leaves a counter + one warn line. ENOENT is the
// expected first-run cold-start path and stays completely silent.
const laneBCounters = {
  storeLoadFailed: 0, // corrupt/unreadable failure-patterns.json → memory lost
  backfillSkippedLines: 0, // JSONL line that could not be parsed during backfill
};
function laneBWarnOnce(detail) {
  if (!globalThis.__yoyFailurePatternsLaneBWarned) {
    globalThis.__yoyFailurePatternsLaneBWarned = true;
    logger.warn(`[FailurePatterns] ${detail} (further occurrences suppressed this session)`);
  }
}

function _ensureDir() {
  const dir = path.dirname(PATTERNS_FILE());
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

function _load() {
  if (_store) return _store;
  try {
    const raw = fs.readFileSync(PATTERNS_FILE(), "utf8");
    _store = JSON.parse(raw);
    if (!Array.isArray(_store.patterns)) _store.patterns = [];
    if (!_store.stats) _store.stats = { totalIngested: 0, totalRecovered: 0 };
  } catch (e) {
    // [Lane B b37] missing/corrupt store used to silently reset the learning library.
    // ENOENT on a first run is normal (no store yet) — stay silent for that case only;
    // anything else (corrupt JSON, EACCES, ...) is counted + warned once. Fail-open: fresh store.
    if (!e || e.code !== "ENOENT") {
      _corruptLoadCount++;
      if (_corruptLoadCount === 1) {
        logger.warn(`[FailurePatterns] pattern store unreadable — starting fresh (${e && e.message})`);
      }
      laneBCounters.storeLoadFailed++; // [#1469 merge] alias counter (PR seam)
    }
    _store = { patterns: [], stats: { totalIngested: 0, totalRecovered: 0 } };
  }
  return _store;
}

function _save() {
  try {
    _ensureDir();
    writeJsonAtomicSync(PATTERNS_FILE(), _store, 2);
  } catch (e) {
    logger.warn(`[FailurePatterns] save failed: ${e.message}`);
  }
}

// Debounced save (batch rapid bursts of failures into one write)
function _saveSoon() {
  if (_saveTimer) return;
  _saveTimer = setTimeout(() => {
    _saveTimer = null;
    _save();
  }, 2000);
}

// ── Safe stringify: never "[object Object]" again ──────────────────────────
//
// [P3-33 2026-10-27] The cap used to be `s.slice(0, maxLen) + "…"` — a RAW cut
// of the serialized JSON, so every oversize packet was written as an
// unterminated string literal. Fleet evidence (1200 rows, 4 days, 6 agents):
// 378 rows (31.5%) carry args of EXACTLY 501 chars that no JSON parser accepts,
// and those are precisely the long one-liners whose command text is the whole
// post-mortem. The packeted args is also the only place `ingestPacket` keeps
// `lastArgs`, so failure-pattern search was blind on the same 31.5%.
//
// Fix: stay inside the byte budget but never break the encoding. Oversize
// values are re-serialized with their SHAPE intact — every argument key
// survives, long strings are cut at a tier that fits, and the packet is marked
// `_truncated: true` / `_origLen: N` so the loss is explicit instead of silent.
const _CLAMP_TIERS = [
  [200, 20], // per-string chars, per-array items
  [120, 10],
  [60, 5],
  [30, 3],
  [12, 2],
  [4, 1],
];
const _MAX_DEPTH = 3;

// ── [P3-160 2026-11-01] The 200-char per-string tier is right for every field
// except the ONE field a shell post-mortem is made of.
//
// Measured on the fleet failure logs (327 dedup rows, 2026-10-31T18:30Z..
// 2026-11-01T05:30Z, five machines): the `command` string is the whole evidence
// for the two largest classes (32 timeout, 26 SHELL SYNTAX GUARD), and rows are
// logged as `command.slice(0,200) + "…"` with `_origLen` up to 33,000. Example,
// GraceRoy 2026-10-31T20:29:09Z: 2,596-byte command stored as 201 chars — 92% of
// the evidence gone — and the surviving text ends mid-path, so the row reads as a
// command that STOPS THERE rather than one that was cut. Two audits in this loop
// (P3-159's next-item note, and the scan-coverage count) reasoned off those
// 200-char prefixes and drew the wrong conclusion about what the agent sent.
//
// The cap is a per-STRING tier, so it cannot be raised globally without pricing
// every row out of the 500-char packet budget. Instead: the keys that carry the
// diagnosis get whatever the caller's budget allows (bounded by it, so the default
// 500-char callers are unchanged), and anything still cut says so in-band instead
// of trailing a bare "…".
const _PRIORITY_KEYS = new Set(["command", "path", "filePath", "script", "query", "url"]);
/** Bytes reserved for the wrapper keys (`command` plus `_truncated`/`_origLen`). */
const _PRIORITY_OVERHEAD = 200;

/** In-band cut marker: unreadable as command text, readable as evidence loss. */
function _cutMarker(dropped) {
  return `…⟪+${dropped}B cut by failure-logger⟫`;
}

function _clampDeep(value, perStr, perArr, depth = 0, key = null, priorityCap = 0) {
  if (typeof value === "string") {
    const priority = depth === 1 && priorityCap > 0 && _PRIORITY_KEYS.has(key);
    const cap = priority ? Math.max(perStr, priorityCap) : perStr;
    return value.length > cap ? value.slice(0, cap) + _cutMarker(value.length - cap) : value;
  }
  if (typeof value === "bigint") return String(value);
  if (value === null || typeof value !== "object") return value;
  if (depth >= _MAX_DEPTH) return "[depth limit]";
  if (Array.isArray(value)) {
    const head = value.slice(0, perArr).map((v) => _clampDeep(v, perStr, perArr, depth + 1));
    if (value.length > perArr) head.push(`…+${value.length - perArr} more`);
    return head;
  }
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = _clampDeep(v, perStr, perArr, depth + 1, k, priorityCap);
  return out;
}

/** Re-serialize an oversize value as VALID JSON within maxLen, keeping its keys. */
function _truncateJson(value, origLen, maxLen) {
  const isPlainObject = value && typeof value === "object" && !Array.isArray(value);
  // Priority keys get the budget, then HALF of it, then a quarter… A single
  // "budget - overhead" attempt is not enough: a 5.9KB command next to a 120-byte
  // `reason` still overflows, and every tier below keeps the same priority cap, so
  // the loop would fall through to the keys-only floor and drop the command — the
  // exact failure this change exists to prevent.
  const allowance = Math.max(200, maxLen - _PRIORITY_OVERHEAD);
  const priorityCaps = [allowance, Math.floor(allowance / 2), Math.floor(allowance / 4), 200];
  for (const priorityCap of priorityCaps) {
    for (const [perStr, perArr] of _CLAMP_TIERS) {
      const clone = _clampDeep(value, perStr, perArr, 0, null, priorityCap);
      const wrapped = isPlainObject
        ? { ...clone, _truncated: true, _origLen: origLen }
        : { _truncated: true, _origLen: origLen, value: clone };
      // Safe without a try: this runs only on the success path of stringify,
      // so `wrapped` is plain data (no cycles); _clampDeep already flattened it.
      const s = JSON.stringify(wrapped);
      if (typeof s === "string" && s.length <= maxLen) return s;
    }
  }
  // Floor: keep the argument NAMES + their types — enough to identify the call.
  const keys = isPlainObject ? Object.keys(value).slice(0, 12) : [];
  return JSON.stringify({ keys, _truncated: true, _origLen: origLen });
}

function _safeStringify(value, maxLen = 500) {
  let s;
  try {
    s = JSON.stringify(value);
  } catch (_) {
    s = undefined; // circular / BigInt
  }
  if (typeof s === "string") {
    return s.length > maxLen ? _truncateJson(value, s.length, maxLen) : s;
  }
  // Not serializable as-is — still emit a parseable object, never a raw inspect dump.
  try {
    const preview = util.inspect(value, { depth: 2, breakLength: Infinity });
    return JSON.stringify({
      _unserializable: true,
      preview: String(preview).slice(0, Math.max(40, maxLen - 60)),
    });
  } catch (_) {
    return JSON.stringify({ _unserializable: true });
  }
}

// ── Error fingerprint: strip volatile parts so same-root-cause collapses ───
// Removes: absolute paths, numbers (line numbers, counts, ports), quoted
// strings (keep structure), timestamps, hex hashes. Keeps the error SHAPE.
function _fingerprint(toolName, errorMessage) {
  const raw = String(errorMessage || "unknown");
  const norm = raw
    .replace(/\/[^\s'"`]+\/[\w.-]+\//g, "<path>") // absolute-ish paths
    // SECURITY NOTE (T2-BC wave-25): \b\d+(\.\d+)?\b — the \. separator makes the
    // two digit runs disjoint (no ambiguous split). Measured LINEAR 4k..32k:
    // ratio <=1.99, worst 0.05ms @32k.
    // eslint-disable-next-line security/detect-unsafe-regex
    .replace(/\b\d+(\.\d+)?\b/g, "<n>") // numbers, ports, line numbers
    .replace(/`[^`]*`/g, "<code>") // inline code spans
    // SECURITY NOTE (T2-BC wave-25): escape-aware quoted-string matcher, the
    // engine's documented lookahead form. Measured LINEAR 4k..32k on open-quote and
    // backslash-flood adversarial shapes (ratio <=2.17, worst 0.12ms @32k).
    // eslint-disable-next-line security/detect-unsafe-regex
    .replace(/(["'])(?:(?=(\\?))\2.)*?\1/g, "<q>") // quoted strings
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
  return `${toolName}::${norm}`;
}

function _matchSignature(toolName, args) {
  // Arg-shape match: same tool + overlapping meaningful arg keys/values
  const keys = args && typeof args === "object" ? Object.keys(args).sort() : [];
  return `${toolName}::args:${keys.join(",")}`;
}

// ── Public API ─────────────────────────────────────────────────────────────

/**
 * Ingest one failure packet (called from tool-telemetry.captureFailurePacket).
 * Aggregates by signature; keeps freshest args/error for retrieval.
 */
function ingestPacket(packet) {
  try {
    const store = _load();
    const toolName = packet?.toolName || "unknown";
    const sig = _fingerprint(toolName, packet?.error);
    const argsStr = _safeStringify(packet?.args);

    let p = store.patterns.find((x) => x.signature === sig);
    if (!p) {
      p = {
        signature: sig,
        toolName,
        count: 0,
        firstSeen: packet?.ts || new Date().toISOString(),
        lastSeen: packet?.ts || new Date().toISOString(),
        lastArgs: argsStr,
        lastError: String(packet?.error || "").slice(0, 1000),
        failCode: packet?.failCode || null,
        recovered: false,
        recoveredAt: null,
      };
      store.patterns.push(p);
    }
    p.count++;
    p.lastSeen = packet?.ts || new Date().toISOString();
    p.lastArgs = argsStr;
    p.lastError = String(packet?.error || "").slice(0, 300);
    if (packet?.failCode) p.failCode = packet.failCode;
    store.stats.totalIngested++;

    // Eviction: cap at MAX_PATTERNS — evict oldest lastSeen among count==1
    if (store.patterns.length > MAX_PATTERNS) {
      store.patterns.sort((a, b) => b.count - a.count || (a.lastSeen < b.lastSeen ? -1 : 1));
      store.patterns = store.patterns.slice(0, MAX_PATTERNS);
    }

    _saveSoon();
    return p;
  } catch (e) {
    logger.warn(`[FailurePatterns] ingest failed: ${e.message}`);
    return null;
  }
}

/**
 * Mark patterns recovered: same tool + same arg-shape succeeded after failing.
 * Called from tool-executor.executeTool() on success. Cheap O(patterns-for-tool).
 */
function markRecovered(toolName, args) {
  try {
    const store = _load();
    const argSig = _matchSignature(toolName, args);
    let marked = 0;
    for (const p of store.patterns) {
      if (p.toolName === toolName && !p.recovered) {
        const pArgKeys = String(p.lastArgs || "")
          .match(/"(\w+)":/g) || [];
        const nowKeys =
          args && typeof args === "object"
            ? Object.keys(args).map((k) => `"${k}":`)
            : [];
        // If ≥50% of the failing call's arg keys appear in the successful call → recovered
        if (pArgKeys.length === 0 || nowKeys.length === 0) continue;
        const overlap = pArgKeys.filter((k) => nowKeys.includes(k)).length;
        if (overlap / Math.max(pArgKeys.length, 1) >= 0.5) {
          p.recovered = true;
          p.recoveredAt = new Date().toISOString();
          marked++;
        }
      }
    }
    if (marked > 0) {
      store.stats.totalRecovered += marked;
      _saveSoon();
    }
    return marked;
  } catch (e) {
    logger.warn(`[FailurePatterns] markRecovered failed: ${e.message}`);
    return 0;
  }
}

/**
 * Search patterns for the LLM (tool: search_failures).
 * Keyword match across toolName + lastError + lastArgs. Returns compact cards.
 */
function search(query, opts = {}) {
  try {
    const store = _load();
    const q = String(query || "").toLowerCase().trim();
    const limit = Math.min(Number(opts.limit) || 10, 25);
    const includeRecovered = opts.includeRecovered !== false; // default: include (recovered = gold)

    let results = store.patterns;
    if (q) {
      results = results.filter((p) => {
        const hay = `${p.toolName} ${p.lastError} ${p.lastArgs} ${p.signature}`.toLowerCase();
        // split query into tokens; require ALL tokens present
        const tokens = q.split(/\s+/).filter(Boolean);
        return tokens.every((t) => hay.includes(t));
      });
    }
    if (!includeRecovered) results = results.filter((p) => !p.recovered);

    results = [...results].sort(
      (a, b) => b.count - a.count || (a.lastSeen < b.lastSeen ? 1 : -1),
    );

    return {
      success: true,
      totalPatterns: store.patterns.length,
      matchCount: results.length,
      patterns: results.slice(0, limit).map((p) => ({
        tool: p.toolName,
        count: p.count,
        recovered: p.recovered,
        firstSeen: p.firstSeen?.slice(0, 10),
        lastSeen: p.lastSeen?.slice(0, 10),
        error: p.lastError,
        args: p.lastArgs,
        failCode: p.failCode,
      })),
    };
  } catch (e) {
    return { success: false, error: `search failed: ${e.message}` };
  }
}

/** Stats for dashboard/health tools */
function getStats() {
  const store = _load();
  const byTool = {};
  for (const p of store.patterns) {
    byTool[p.toolName] = byTool[p.toolName] || { patterns: 0, failures: 0, recovered: 0 };
    byTool[p.toolName].patterns++;
    byTool[p.toolName].failures += p.count;
    if (p.recovered) byTool[p.toolName].recovered++;
  }
  return {
    totalPatterns: store.patterns.length,
    totalIngested: store.stats.totalIngested,
    totalRecovered: store.stats.totalRecovered,
    byTool,
  };
}

/** One-time backfill: aggregate an existing failure-log.jsonl into patterns */
function backfill(jsonlPath) {
  try {
    if (!fs.existsSync(jsonlPath)) {
      return { success: false, error: `not found: ${jsonlPath}` };
    }
    const lines = fs.readFileSync(jsonlPath, "utf8").split("\n").filter(Boolean);
    let ingested = 0;
    let skipped = 0;
    for (const line of lines) {
      try {
        const packet = JSON.parse(line);
        ingestPacket(packet);
        ingested++;
      } catch (e) {
        // LaneB §5: `skipped` is already in the return payload, but a corrupt
        // line dropping a failure packet deserved one warn + a count too.
        laneBCounters.backfillSkippedLines++;
        laneBWarnOnce(`backfill: skipped un-parseable JSONL line: ${(e && e.message) || e}`);
        skipped++;
      }
    }
    _save(); // flush immediately after backfill
    return { success: true, ingested, skipped, total: _load().patterns.length };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

module.exports = {
  ingestPacket,
  markRecovered,
  search,
  getStats,
  backfill,
  _fingerprint, // exported for tests
  _safeStringify, // exported for tests
  __laneBStats, // [Lane B b37] pin-test visibility seam

  // [#1469 merge] additive PR seams — live counter object + reset. No behaviour.
  __laneBCounters: laneBCounters,
  __laneBResetForTest() {
    laneBCounters.storeLoadFailed = 0;
    laneBCounters.backfillSkippedLines = 0;
    globalThis.__yoyFailurePatternsLaneBWarned = false;
    _corruptLoadCount = 0;
    _store = null;
  },
};

// [Lane B b37] visibility seam for pin tests
function __laneBStats() {
  return { corruptLoadCount: _corruptLoadCount };
}
