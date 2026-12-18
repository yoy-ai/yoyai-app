/**
 * embed-memo.js — in-process LRU memo for single-text query embeddings.
 *
 * WHY THIS EXISTS
 * ---------------
 * `local-embedder.embed(text)` proxies EVERY call to the BGE-M3 child process
 * over IPC (concurrency = 1). A recall turn routinely issues several queries,
 * and agents re-ask near-identical questions across turns (same topic, same
 * entity, same file). Each repeat paid a full IPC round-trip for a vector that
 * is a pure function of the text.
 *
 * Embeddings are deterministic: same text -> same 1024-D vector, always. So a
 * memo layer is a *pure* optimisation — it cannot change a single result, only
 * the time taken to produce it.
 *
 * CONTRACT
 * --------
 *   - Key  : sha256(text) — text is the only input to the embedding.
 *   - Value: a COPY of the vector. Callers that mutate their result can never
 *            corrupt a later hit (vectors are 1024 floats; the copy is free
 *            next to the IPC it replaces).
 *   - Miss / disabled / oversized -> null, and the caller falls through to the
 *     real embedder untouched. This module NEVER throws and NEVER blocks.
 *   - null/empty embeddings are never stored, so a failed embed cannot poison
 *     the cache with a permanent null.
 *
 * KILL SWITCH
 * -----------
 *   YOY_DISABLE_EMBED_MEMO=1   -> every get() misses, every set() is a no-op.
 *   YOY_EMBED_MEMO_CAP=<n>     -> LRU capacity (default 256 entries ~ 2 MB).
 *
 * Observability: getStats() exposes hits/misses/evictions/skips so recall
 * latency work can be measured instead of guessed.
 */
"use strict";

const crypto = require("crypto");

const DEFAULT_CAP = 256;
const HARD_MAX_CAP = 4096;

function _cap() {
  const raw = Number(process.env.YOY_EMBED_MEMO_CAP);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_CAP;
  return Math.min(Math.floor(raw), HARD_MAX_CAP);
}

function _disabled() {
  return process.env.YOY_DISABLE_EMBED_MEMO === "1";
}

/** @type {Map<string, number[]>} insertion order === LRU order */
const _cache = new Map();
const _stats = { hits: 0, misses: 0, evictions: 0, skips: 0, stores: 0 };

function _key(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("base64");
}

function _copy(vector) {
  // Float64Array/Array both supported; slice() is the cheapest faithful copy.
  return typeof vector.slice === "function" ? vector.slice() : null;
}

/**
 * Look up a cached embedding for `text`.
 * @param {string} text
 * @returns {number[]|null} a copy of the vector, or null on miss/disabled
 */
function get(text) {
  try {
    if (_disabled() || typeof text !== "string" || text.length === 0) {
      _stats.skips++;
      return null;
    }
    const k = _key(text);
    if (!_cache.has(k)) {
      _stats.misses++;
      return null;
    }
    const hit = _cache.get(k);
    // Refresh LRU position: delete + re-set moves it to the newest slot.
    _cache.delete(k);
    _cache.set(k, hit);
    _stats.hits++;
    return _copy(hit);
  } catch (_) {
    return null; // memo must never break the caller
  }
}

/**
 * Store an embedding for `text`. No-op for empty/invalid input.
 * @param {string} text
 * @param {number[]} vector
 * @returns {boolean} true if stored
 */
function set(text, vector) {
  try {
    if (_disabled() || typeof text !== "string" || text.length === 0) {
      _stats.skips++;
      return false;
    }
    if (!vector || typeof vector.length !== "number" || vector.length === 0) return false;
    const cap = _cap();
    const k = _key(text);
    if (_cache.has(k)) _cache.delete(k);
    _cache.set(k, _copy(vector));
    _stats.stores++;
    while (_cache.size > cap) {
      const oldest = _cache.keys().next().value;
      _cache.delete(oldest);
      _stats.evictions++;
    }
    return true;
  } catch (_) {
    return false;
  }
}

/** @returns {{hits:number,misses:number,evictions:number,skips:number,stores:number,size:number,cap:number,disabled:boolean}} */
function getStats() {
  const total = _stats.hits + _stats.misses;
  return {
    ..._stats,
    size: _cache.size,
    cap: _cap(),
    disabled: _disabled(),
    hitRate: total > 0 ? Number((_stats.hits / total).toFixed(4)) : 0,
  };
}

/** Drop every entry. Used by tests and by memory-pressure paths. */
function clear() {
  _cache.clear();
  _stats.hits = 0;
  _stats.misses = 0;
  _stats.evictions = 0;
  _stats.skips = 0;
  _stats.stores = 0;
}

module.exports = { get, set, getStats, clear, DEFAULT_CAP, HARD_MAX_CAP };
