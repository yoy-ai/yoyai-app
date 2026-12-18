/**
 * MemoryMetadata — Structured indexing for persistent memories
 *
 * Responsibilities:
 * - Store metadata for each memory (domain, priority, tags, timestamps, access tracking)
 * - Index memories by domain + priority for fast filtering
 * - Track access patterns (when was this memory last used, how many times?)
 * - Validate metadata schema
 * - Persist metadata index across sessions
 *
 * Phase 1: Metadata & Indexing Foundation
 * Author: Brian Lee
 * Date: 2026-04-10
 */

const fs = require("fs");
const path = require("path");
const { getPath } = require("../runtime/paths");
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write");
const { withRmwLockSync } = require("../runtime/util/rmw-lock");

class MemoryMetadata {
  /** [C774] a tombstone outlives any stale in-memory cache (7d horizon). */
  static get TOMBSTONE_TTL_MS() {
    return 7 * 24 * 60 * 60 * 1000;
  }

  /**
   * @param {string} userDataPath - Path to user data directory
   */
  constructor(userDataPath) {
    this.userDataPath = userDataPath;
    this.metadataPath = path.join(getPath("memories", userDataPath), "_metadata.json");
    this.index = this.loadIndex();
    // [C774] keys deleted locally but not yet merged against on-disk state —
    // a plain union merge would resurrect them from the other instance's write.
    this._pendingDeletes = new Set();
  }

  /**
   * Load metadata index from disk, or create empty index
   * @returns {Object} metadata index: { key: { domain, priority, tags, created, updated, source, accessCount, lastAccessed } }
   */
  loadIndex() {
    try {
      if (fs.existsSync(this.metadataPath)) {
        const data = fs.readFileSync(this.metadataPath, "utf8");
        return JSON.parse(data);
      }
    } catch (e) {
      console.warn("[MemoryMetadata] Failed to load index:", e.message);
    }
    return {};
  }

  /**
   * Save metadata index to disk
   */
  saveIndex() {
    try {
      const dir = path.dirname(this.metadataPath);
      fs.mkdirSync(dir, { recursive: true });
      // [C774] merge under RMW lock: fresh authoritative disk read INSIDE the
      // lock, apply tombstoned deletes, overlay local entries (per-key
      // ours-wins — local entries were just touched, so newest truth), write,
      // then resync the in-memory cache. Fixes lost-update across instances.
      this.index = withRmwLockSync(this.metadataPath, () => {
        let merged = {};
        try {
          merged = JSON.parse(fs.readFileSync(this.metadataPath, "utf8"));
          if (!merged || typeof merged !== "object" || Array.isArray(merged)) merged = {};
        } catch (_) {
          if (global.YOY_DEBUG)
            console.warn("[catch][memory-metadata]", _?.message ? _.message : String(_).slice(0, 80));
        }
        // Tombstones: shared sidecar so an instance whose stale cache still
        // holds a deleted key cannot resurrect it on its next save.
        const tombs = this._loadTombstones();
        for (const k of this._pendingDeletes) tombs[k] = new Date().toISOString();
        const now = Date.now();
        const live = {};
        for (const [k, at] of Object.entries(tombs)) {
          const ts = Date.parse(at);
          if (!Number.isNaN(ts) && now - ts < MemoryMetadata.TOMBSTONE_TTL_MS) {
            live[k] = at;
            delete merged[k];
          }
        }
        Object.assign(merged, this.index);
        for (const k of Object.keys(live)) delete merged[k];
        writeJsonAtomicSync(this.metadataPath, merged);
        writeJsonAtomicSync(this._tombstonePath, live);
        return merged;
      });
      this._pendingDeletes.clear();
    } catch (e) {
      console.error("[MemoryMetadata] Failed to save index:", e.message);
    }
  }

  /** [C774] shared delete-tombstone sidecar (cross-instance). */
  get _tombstonePath() {
    return this.metadataPath + ".tombstones.json";
  }

  _loadTombstones() {
    try {
      const t = JSON.parse(fs.readFileSync(this._tombstonePath, "utf8"));
      if (t && typeof t === "object" && !Array.isArray(t)) return t;
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch][memory-metadata]", _?.message ? _.message : String(_).slice(0, 80));
    }
    return {};
  }

  /**
   * Record metadata when a memory is written
   */
  recordMemory(key, { value, domain = "personal", priority = "normal", tags = [], source = "memory_write" } = {}) {
    const now = new Date().toISOString();
    const existing = this.index[key];

    const entry = {
      key,
      domain: this.validateDomain(domain),
      priority: this.validatePriority(priority),
      tags: Array.isArray(tags) ? tags : [],
      created: existing?.created || now,
      updated: now,
      source,
      accessCount: existing?.accessCount || 0,
      lastAccessed: existing?.lastAccessed || null,
      valueLength: typeof value === "string" ? value.length : String(JSON.stringify(value) ?? "").length,
    };

    this.index[key] = entry;
    this.saveIndex();
  }

  /**
   * Mark a memory as accessed
   */
  recordAccess(key) {
    if (this.index[key]) {
      this.index[key].accessCount = (this.index[key].accessCount || 0) + 1;
      this.index[key].lastAccessed = new Date().toISOString();
      this.saveIndex();
    }
  }

  /**
   * Get all memories in a specific domain
   */
  getByDomain(domain, priority = null) {
    return Object.entries(this.index)
      .filter(([k, v]) => v.domain === domain && (!priority || v.priority === priority))
      .map(([k, v]) => ({ ...v, key: k }));
  }

  /**
   * Get all memories with a specific priority level
   */
  getByPriority(priority, domain = null) {
    return Object.entries(this.index)
      .filter(([k, v]) => v.priority === priority && (!domain || v.domain === domain))
      .map(([k, v]) => ({ ...v, key: k }));
  }

  /**
   * Get all memories with a specific tag
   */
  getByTag(tag) {
    return Object.entries(this.index)
      .filter(([k, v]) => v.tags?.includes(tag))
      .map(([k, v]) => ({ ...v, key: k }));
  }

  /**
   * Get memories by source (how they were created)
   */
  getBySource(source) {
    return Object.entries(this.index)
      .filter(([k, v]) => v.source === source)
      .map(([k, v]) => ({ ...v, key: k }));
  }

  /**
   * Get memories sorted by access count (most frequently used first)
   */
  getMostUsed(limit = null) {
    const sorted = Object.entries(this.index)
      .map(([k, v]) => ({ ...v, key: k }))
      .sort((a, b) => (b.accessCount || 0) - (a.accessCount || 0));
    return limit ? sorted.slice(0, limit) : sorted;
  }

  /**
   * Get memories created recently (within last N days)
   */
  getRecent(days = 7) {
    const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    return Object.entries(this.index)
      .filter(([k, v]) => v.created >= cutoff)
      .map(([k, v]) => ({ ...v, key: k }))
      .sort((a, b) => new Date(b.created) - new Date(a.created));
  }

  /**
   * Get all memories (with optional filtering)
   */
  getAll(filters = {}) {
    let results = Object.entries(this.index).map(([k, v]) => ({ ...v, key: k }));

    if (filters.domain) {
      results = results.filter((m) => m.domain === filters.domain);
    }
    if (filters.priority) {
      results = results.filter((m) => m.priority === filters.priority);
    }
    if (filters.tag) {
      results = results.filter((m) => m.tags?.includes(filters.tag));
    }
    if (filters.source) {
      results = results.filter((m) => m.source === filters.source);
    }

    return results;
  }

  /**
   * Delete metadata entry
   */
  deleteEntry(key) {
    // [C774] the delete intent targets the SHARED store: the key may exist
    // on disk (written by another instance) even when this stale cache never
    // saw it. Record the tombstone unconditionally — the merge under the
    // lock is what makes it stick cross-instance.
    delete this.index[key];
    this._pendingDeletes.add(key);
    this.saveIndex();
  }

  /**
   * Get statistics about the memory system
   */
  getStats() {
    const entries = Object.values(this.index);
    const stats = {
      total: entries.length,
      byDomain: {},
      byPriority: {},
      bySource: {},
      totalAccesses: 0,
      oldestMemory: null,
      newestMemory: null,
      mostUsed: null,
    };

    entries.forEach((entry) => {
      stats.byDomain[entry.domain] = (stats.byDomain[entry.domain] || 0) + 1;
      stats.byPriority[entry.priority] = (stats.byPriority[entry.priority] || 0) + 1;
      stats.bySource[entry.source] = (stats.bySource[entry.source] || 0) + 1;
      stats.totalAccesses += entry.accessCount || 0;
    });

    if (entries.length > 0) {
      const sorted = entries.sort((a, b) => new Date(a.created) - new Date(b.created));
      stats.oldestMemory = { key: sorted[0].key, created: sorted[0].created };
      stats.newestMemory = { key: sorted[sorted.length - 1].key, created: sorted[sorted.length - 1].created };
    }

    const mostUsed = entries.sort((a, b) => (b.accessCount || 0) - (a.accessCount || 0))[0];
    if (mostUsed) {
      stats.mostUsed = { key: mostUsed.key, accessCount: mostUsed.accessCount };
    }

    return stats;
  }

  /**
   * Validate domain value
   */
  validateDomain(domain) {
    const valid = ["yoy_ai", "code", "project", "personal", "lessons"];
    return valid.includes(domain) ? domain : "personal";
  }

  /**
   * Validate priority value
   */
  validatePriority(priority) {
    const valid = ["critical", "high", "normal", "reference"];
    return valid.includes(priority) ? priority : "normal";
  }
}

module.exports = { MemoryMetadata };
