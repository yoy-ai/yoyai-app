"use strict";
/**
 * knowledge-base-semantic.js — semantic (vector) lane for the Knowledge Base.
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY THIS FILE EXISTS
 *   KnowledgeBase.query() was keyword-only (`searchMode: "fts"`). The comment in
 *   knowledge-base.js claimed "vector search is handled by DCI semantic.js" —
 *   but DCI semantic.js indexes CONVERSATIONS + LESSONS only (zero KB
 *   references), so a user's Knowledge Base files were NEVER embedded anywhere
 *   and could only be found by literal token overlap.
 *
 *   This module adds the missing lane: per-record embeddings + cosine search,
 *   used by KnowledgeBase.query() as a hybrid (FTS + semantic) second pass.
 *
 * DESIGN CONTRACTS
 *   - Fail-open: every error path returns [] / null. A broken embedder must
 *     never break a KB query or a KB save.
 *   - Non-blocking: indexing is queued + debounced; save() never awaits it.
 *   - Local only: uses the in-process BGE-M3 embedder (global.localEmbedder,
 *     lazily required from ../../memory/local-embedder) — no cloud calls.
 *   - Bounded: MAX_DOCS caps the vector cache; text sent to the embedder is
 *     capped at MAX_EMBED_CHARS.
 */

const fs = require("fs");
const path = require("path");
const logger = require("../logger.js"); // same module knowledge-base.js uses

const DEFAULT_DIM = 1024;
// [w1222-KB-EMBED-CAP] Measured on David's 47,277-record KB (2026-12-22):
// 41% of records carry rawText longer than 2000 chars (median 1513, p75 2442,
// p90 3772). The old 2000-char cap silently dropped the tail of those documents
// from the semantic lane. 4000 chars covers ~93% of records in full and is
// still far inside bge-m3's 8k-token window.
const MAX_EMBED_CHARS = 4000;
const MAX_DOCS = 20000;
const MIN_SCORE = 0.35; // cosine floor — below this a vector hit is noise
const QUEUE_DEBOUNCE_MS = 400;
// [w1222-KB-BACKFILL-LOOP] The vector cache is rewritten wholesale (49 MB at
// 2.3k records, ~420 MB at the MAX_DOCS cap). A continuous backfill dirties it
// every round, so bound the write rate: at most one flush per 30 s.
const SAVE_MIN_INTERVAL_MS = 30000;

function _cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return 0;
  const n = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i];
    const y = b[i];
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/** Text that represents a KB record for embedding purposes. */
function recordEmbeddingText(rec) {
  if (!rec || typeof rec !== "object") return "";
  const parts = [rec.filename || "", rec.what_about || "", rec.summary || ""];
  if (Array.isArray(rec.tags)) parts.push(rec.tags.join(" "));
  if (Array.isArray(rec.people_names)) parts.push(rec.people_names.join(" "));
  if (Array.isArray(rec.company_names)) parts.push(rec.company_names.join(" "));
  if (Array.isArray(rec.locations)) parts.push(rec.locations.join(" "));
  const body = rec.rawText || rec.content || "";
  if (body) parts.push(String(body).slice(0, MAX_EMBED_CHARS));
  return parts.filter(Boolean).join("\n").trim();
}

class KBSemanticIndex {
  /**
   * @param {object} opts — { vectorsPath, log }
   */
  constructor(opts = {}) {
    this._vectorsPath = opts.vectorsPath || null;
    this._vectors = new Map(); // fileId → { v: number[], h: string|null }
    this._queue = new Map(); // fileId → record
    this._timer = null;
    this._busy = false;
    this._dirty = false;
    this._saveTimer = null;
    this._lastSaveAt = 0;
    this._stats = { indexed: 0, skipped: 0, failed: 0, searches: 0, hits: 0, backfilled: 0 };
  }

  init() {
    try {
      if (this._vectorsPath && fs.existsSync(this._vectorsPath)) {
        const raw = JSON.parse(fs.readFileSync(this._vectorsPath, "utf8"));
        if (raw && typeof raw === "object") {
          for (const [id, entry] of Object.entries(raw)) {
            if (entry && Array.isArray(entry.v) && entry.v.length > 0) {
              this._vectors.set(id, { v: entry.v, h: entry.h || null });
            }
          }
        }
      }
    } catch (e) {
      /* corrupt / unreadable vector cache — start empty, FTS lane is unaffected */
      logger.debug("[KBSemantic] " + "vector cache unreadable, starting empty: " + ((e && e.message) || e));
    }
    return this;
  }

  size() {
    return this._vectors.size;
  }

  /** [w1222-KB-BACKFILL-LOOP] Cheap check — is this record already embedded? */
  has(fileId) {
    return this._vectors.has(fileId);
  }

  stats() {
    return { ...this._stats, vectors: this._vectors.size, queued: this._queue.size };
  }

  /** Resolve the local embedder (global first — DCI already holds it — then lazy require). */
  _embedder() {
    try {
      if (global.localEmbedder && typeof global.localEmbedder.embed === "function") return global.localEmbedder;
    } catch (e) {
      /* global access failed — fall through to the require path */
      logger.debug("[KBSemantic] " + "global.localEmbedder inaccessible: " + ((e && e.message) || e));
    }
    try {
      const mod = require("../../memory/local-embedder.js");
      if (mod && typeof mod.embed === "function") return mod;
    } catch (e) {
      /* embedder not installed in this runtime — semantic lane stays dormant (fail-open) */
      logger.debug("[KBSemantic] " + "local-embedder unavailable: " + ((e && e.message) || e));
    }
    return null;
  }

  async _embed(text) {
    const emb = this._embedder();
    if (!emb) return null;
    try {
      const v = await emb.embed(text);
      if (Array.isArray(v) && v.length > 0) return v;
      return null;
    } catch (e) {
      this._stats.failed += 1;
      logger.debug("[KBSemantic] " + "embed failed: " + ((e && e.message) || e));
      return null;
    }
  }

  /**
   * Fire-and-forget: queue a record to be embedded. Never throws.
   */
  queueRecord(rec) {
    try {
      if (!rec || !rec.fileId) return;
      if (this._vectors.size >= MAX_DOCS && !this._vectors.has(rec.fileId)) {
        this._stats.skipped += 1;
        return;
      }
      this._queue.set(rec.fileId, rec);
      if (this._timer) return;
      const t = setTimeout(() => {
        this._timer = null;
        this._flushQueue().catch(() => {
          /* _flushQueue is already fail-open per item; nothing left to do */
        });
      }, QUEUE_DEBOUNCE_MS);
      if (t && typeof t.unref === "function") t.unref();
      this._timer = t;
    } catch (e) {
      /* queueing must never break a save */
      logger.debug("[KBSemantic] " + "queueRecord failed: " + ((e && e.message) || e));
    }
  }

  async _flushQueue() {
    if (this._busy) return;
    this._busy = true;
    try {
      const batch = Array.from(this._queue.entries());
      this._queue.clear();
      for (const [fileId, rec] of batch) {
        const text = recordEmbeddingText(rec);
        if (text.length < 12) {
          this._stats.skipped += 1;
          continue;
        }
        const v = await this._embed(text);
        if (!v) continue;
        this._vectors.set(fileId, { v, h: rec.contentHash || null });
        this._stats.indexed += 1;
        this._dirty = true;
      }
      if (this._dirty) this._scheduleSave();
    } finally {
      this._busy = false;
    }
  }

  _scheduleSave() {
    if (this._saveTimer) return;
    // [w1222-KB-BACKFILL-LOOP] Bound the write rate: the cache is rewritten
    // wholesale, so a continuous backfill must not flush 2 s after every round.
    const since = Date.now() - (this._lastSaveAt || 0);
    const delay = Math.max(2000, SAVE_MIN_INTERVAL_MS - since);
    const t = setTimeout(() => {
      this._saveTimer = null;
      this._saveNow();
    }, delay);
    if (t && typeof t.unref === "function") t.unref();
    this._saveTimer = t;
  }

  _saveNow() {
    if (!this._vectorsPath || !this._dirty) return Promise.resolve();
    try {
      const out = {};
      for (const [id, entry] of this._vectors.entries()) out[id] = entry;
      this._dirty = false;
      this._lastSaveAt = Date.now();
      // [w1222-KB-BACKFILL-LOOP] Atomic swap: a crash mid-write must never leave
      // a truncated vectors.json (that would cost a full re-embed).
      const tmp = this._vectorsPath + ".tmp";
      return fs.promises
        .writeFile(tmp, JSON.stringify(out), "utf8")
        .then(() => fs.promises.rename(tmp, this._vectorsPath))
        .catch((e) => {
          /* best-effort persistence — an unwritten vector cache only costs a re-embed */
          logger.debug("[KBSemantic] " + "vector cache write skipped: " + ((e && e.message) || e));
        });
    } catch (e) {
      logger.debug("[KBSemantic] " + "vector cache write threw: " + ((e && e.message) || e));
      return Promise.resolve();
    }
  }

  /** Awaitable flush, for tests and shutdown. */
  async flush() {
    await this._flushQueue();
    await this._saveNow();
  }

  /**
   * Semantic search.
   * @returns {Promise<Array<{fileId: string, score: number}>>} best-first
   */
  async search(query, limit = 10) {
    try {
      this._stats.searches += 1;
      if (!query || this._vectors.size === 0) return [];
      const qv = await this._embed(String(query).slice(0, MAX_EMBED_CHARS));
      if (!qv) return [];
      const scored = [];
      for (const [fileId, entry] of this._vectors.entries()) {
        const s = _cosine(qv, entry.v);
        if (s >= MIN_SCORE) scored.push({ fileId, score: s });
      }
      scored.sort((a, b) => b.score - a.score);
      const top = scored.slice(0, Math.max(1, limit));
      this._stats.hits += top.length;
      return top;
    } catch (e) {
      logger.debug("[KBSemantic] " + "search failed: " + ((e && e.message) || e));
      return [];
    }
  }

  /**
   * Queue records that have no vector yet (existing KBs indexed before this lane).
   * @param {Array} records — index projection records (must carry fileId)
   * @param {number} limit — max records queued per call
   */
  backfill(records, limit = 100) {
    let queued = 0;
    try {
      if (!Array.isArray(records)) return 0;
      for (const rec of records) {
        if (queued >= limit) break;
        if (!rec || !rec.fileId) continue;
        if (this._vectors.has(rec.fileId)) continue;
        this.queueRecord(rec);
        queued += 1;
        this._stats.backfilled += 1;
      }
    } catch (e) {
      /* backfill is best-effort */
      logger.debug("[KBSemantic] " + "backfill failed: " + ((e && e.message) || e));
    }
    return queued;
  }
}

module.exports = { KBSemanticIndex, recordEmbeddingText, _cosine, DEFAULT_DIM };
