"use strict";
/**
 * Ollama model resolver (2026-11-22).
 *
 * WHY: the local lane asked Ollama for `llama3.3:70b` — a model id that only
 * exists in the renderer's hardcoded catalogue, not on the machine (installed:
 * markgor-abl:3b, llama3.1:8b, qwen2.5:3b-16k). Every local turn therefore
 * 404'd, the failover list ended up empty, and the caller received
 * `success:true, response:""` — an empty "success" card a user cannot act on.
 *
 * RULE: a local request may only name a model that is actually installed. If the
 * requested id is not there (or is only a partial tag like `qwen2.5:3b` when the
 * box has `qwen2.5:3b-16k`), resolve it to an installed one in this order:
 *   1. exact match
 *   2. same-family tag prefix (both directions)
 *   3. the caller's preferred model (the provider's key entry)
 *   4. the machine's configured active local model
 *   5. the first installed chat-capable model
 * Embedding-only models (nomic-embed-text, bge, mxbai-embed…) are never chosen
 * for chat.
 */

const DEFAULT_BASE = "http://127.0.0.1:11434";
const CACHE_MS = 60_000;
let _cache = { at: 0, base: "", models: [] };

function _isEmbeddingModel(name) {
  return /embed|bge-|mxbai|e5-|minilm/i.test(name || "");
}

function _normalizeTag(name) {
  return String(name || "")
    .trim()
    .toLowerCase();
}

/** Installed model names, cached for 60s. Never throws — returns [] on failure. */
async function listInstalledModels(baseUrl, fetchImpl) {
  const base = (baseUrl || DEFAULT_BASE).replace(/\/v1\/?$/, "").replace(/\/$/, "");
  const now = Date.now();
  if (_cache.base === base && now - _cache.at < CACHE_MS) return _cache.models;
  try {
    const doFetch = typeof fetchImpl === "function" ? fetchImpl : fetch;
    const res = await doFetch(`${base}/api/tags`, { method: "GET" });
    if (!res.ok) return _cache.base === base ? _cache.models : [];
    const body = await res.json();
    const models = (Array.isArray(body?.models) ? body.models : [])
      .map((m) => (typeof m === "string" ? m : m?.name || m?.model))
      .filter((n) => typeof n === "string" && n.length > 0);
    _cache = { at: now, base, models };
    return models;
  } catch {
    return _cache.base === base ? _cache.models : [];
  }
}

/**
 * @param {string} requested model id the caller asked for
 * @param {{baseUrl?: string, preferred?: string, active?: string}} [opts]
 * @returns {Promise<{model: string, resolvedFrom?: string, available: string[]}>}
 */
async function resolveOllamaModel(requested, opts = {}) {
  const installed = await listInstalledModels(opts.baseUrl, opts.fetchImpl);
  if (!installed.length) {
    // Empty list = either nothing installed or the server could not be asked.
    // The caller must still get the requested model back (never throw), but it
    // needs to know which of the two it is to show an honest message.
    return { model: requested, available: [], unavailable: true };
  }
  const chatCapable = installed.filter((n) => !_isEmbeddingModel(n));
  // An embedding-only box must NOT be handed a chat request: nomic-embed-text
  // answers with a 400 ("does not support chat") and the user sees a dead agent.
  if (!chatCapable.length) return { model: requested, available: installed, noChatModel: true };
  const pool = chatCapable;
  const want = _normalizeTag(requested);
  const exact = pool.find((n) => _normalizeTag(n) === want);
  if (exact) return { model: exact, available: installed };
  if (want) {
    const prefixed = pool.find((n) => {
      const t = _normalizeTag(n);
      return t.startsWith(want + ":") || t.startsWith(want) || want.startsWith(t);
    });
    if (prefixed) return { model: prefixed, resolvedFrom: requested, available: installed };
  }
  for (const candidate of [opts.preferred, opts.active]) {
    const c = _normalizeTag(candidate);
    if (!c) continue;
    const hit = pool.find((n) => _normalizeTag(n) === c);
    if (hit) return { model: hit, resolvedFrom: requested, available: installed };
  }
  return { model: pool[0], resolvedFrom: requested, available: installed };
}

function _resetCacheForTests() {
  _cache = { at: 0, base: "", models: [] };
}

module.exports = { resolveOllamaModel, listInstalledModels, _resetCacheForTests, _isEmbeddingModel };
