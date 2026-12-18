/**
 * memory-counters.js — Unified measurement counters for the memory subsystem
 * =============================================================================
 * W0 (2026-10-22). AME R6 verdict: every claim about the memory system before
 * this file was unmeasurable — "50.7% indexed", "0% playbook hit rate",
 * "40 vs 500 vs 88 capacity" were all reconstructed after the fact from
 * inconsistent statistics. Without counters you cannot prove a change helped
 * or hurt, so you cannot safely change anything.
 *
 * WHAT IT MEASURES (append-only integer counters, flushed debounced)
 *   hint_injections / hint_bytes    — how much procedural memory actually
 *                                     entered the prompt, per turn
 *   lookup_hits / lookup_misses     — did the pointer get resolved?
 *   playbook_stored / archived / evicted — procedural memory lifecycle
 *   rmb_written / rmb_failed        — did the Reusable Method Block land on disk?
 *
 * DESIGN RULES (non-negotiable)
 *   1. Never throws, never blocks a chat turn (all fs in try/catch).
 *   2. Writes ONLY inside <dataDir>/memories/dci/metrics/ — never near lessons.
 *   3. Monotonic integers only — no deletes, no rewrites of other files.
 *   4. Flush is debounced (2s) + best-effort on process exit.
 */

const fs = require("fs");
const path = require("path");

const FLUSH_DEBOUNCE_MS = 2000;
const MAX_KEYS = 64;

class MemoryCounters {
  /**
   * @param {{dataDir?: string|null, filePath?: string|null, profileDir?: string|null}} opts
   */
  constructor({ dataDir = null, filePath = null, profileDir = null, dciDir = null } = {}) {
    this._file = filePath || null;
    if (!this._file && dciDir) {
      this._file = path.join(dciDir, "metrics", "counters.json");
    }
    if (!this._file && (profileDir || dataDir)) {
      const root = profileDir || dataDir;
      this._file = path.join(root, "memories", "dci", "metrics", "counters.json");
    }
    this._data = null;
    this._dirty = false;
    this._timer = null;
    this._exitHooked = false;
  }

  _load() {
    if (this._data) return this._data;
    this._data = {};
    if (!this._file) return this._data;
    try {
      if (fs.existsSync(this._file)) {
        const parsed = JSON.parse(fs.readFileSync(this._file, "utf8"));
        if (parsed && typeof parsed === "object") {
          for (const [k, v] of Object.entries(parsed)) {
            if (Number.isFinite(v)) this._data[k] = v;
          }
        }
      }
    } catch {
      // corrupt counters must never break anything — keep the empty map
      return this._data;
    }
    // fix 2026-10-22: this return was missing. When the counters file did not
    // exist yet (the normal first-use case) control fell out of the try block
    // and _load() returned undefined, so the FIRST inc() threw inside
    // Object.keys(undefined) and was silently swallowed (returned 0): the first
    // increment was lost and flush() had nothing to write. Caught by the W0
    // suite — exactly the class of defect W0 exists to expose.
    return this._data;
  }

  /** Increment a counter. Returns the new value (0 on any failure). */
  inc(key, n = 1) {
    try {
      if (typeof key !== "string" || !key) return 0;
      const data = this._load();
      if (!(key in data) && Object.keys(data).length >= MAX_KEYS) return 0;
      const delta = Number.isFinite(n) ? n : 1;
      data[key] = (data[key] || 0) + delta;
      this._scheduleFlush();
      return data[key];
    } catch {
      return 0;
    }
  }

  /** Read one counter (default 0). */
  get(key) {
    try {
      return this._load()[key] || 0;
    } catch {
      return 0;
    }
  }

  /** Snapshot of all counters (never the live object). */
  snapshot() {
    try {
      return { ...this._load() };
    } catch {
      return {};
    }
  }

  /** Drop in-memory counters (test isolation). Does not touch disk. */
  reset() {
    this._data = {};
    this._dirty = false;
    return true;
  }

  _scheduleFlush() {
    this._dirty = true;
    if (!this._file) return;
    if (!this._exitHooked && typeof process !== "undefined" && process.once) {
      this._exitHooked = true;
      try {
        process.once("exit", () => this.flush());
      } catch {
        // no process hook available (worker/sandbox) — debounced flush still applies
        return;
      }
    }
    if (this._timer) return;
    try {
      this._timer = setTimeout(() => {
        this._timer = null;
        this.flush();
      }, FLUSH_DEBOUNCE_MS);
      if (this._timer && typeof this._timer.unref === "function") this._timer.unref();
    } catch {
      // timer unavailable — counters stay in memory, never fatal
      return;
    }
  }

  /** Write counters to disk now. Best effort. */
  flush() {
    try {
      if (!this._dirty || !this._file) return false;
      fs.mkdirSync(path.dirname(this._file), { recursive: true });
      fs.writeFileSync(this._file, JSON.stringify(this._data, null, 2), "utf8");
      this._dirty = false;
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * Process-wide singleton. Lazily created so requiring this module is free.
 * @param {string} [profileDir]
 */
let _singleton = null;
/**
 * @param {string|{profileDir?:string|null, dciDir?:string|null, filePath?:string|null}} [where]
 *   Bare string is treated as profileDir (legacy). Object form allows the
 *   playbook/lesson layers to point at the exact DCI directory.
 */
function getCounters(where) {
  if (!_singleton) {
    const opts = typeof where === "string" ? { profileDir: where } : where || {};
    _singleton = new MemoryCounters(opts);
  }
  return _singleton;
}

module.exports = { MemoryCounters, getCounters, FLUSH_DEBOUNCE_MS };
