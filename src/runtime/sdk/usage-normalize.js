/**
 * usage-normalize.js — R04-F001/F002
 *
 * ONE normaliser for provider token usage. Before this file there were five
 * different cache-field chains in the codebase and they disagreed:
 *
 *   agent.js:3574        cachedInputTokens || cachedTokens || cacheReadInputTokens
 *                        || raw.prompt_cache_hit_tokens            (complete)
 *   engine.js:808        prompt_tokens_details.cached_tokens only   (no DeepSeek)
 *   engine.js:736        _cache_read only                           (anthropic)
 *   main.js (streams)    cache_read_input_tokens only  /  details.cached_tokens only
 *   main.js:3514 badge   cached_tokens || details.cached_tokens || cache_read…
 *                        -> MISSING cachedInputTokens (the real AI SDK v6 field)
 *
 * Consequence: the UI badge reported 0% cache for turns that genuinely hit the
 * cache, and Anthropic turns under-counted total tokens (input_tokens EXCLUDES
 * cache_read/cache_creation on the wire, so `input + output` is not the total).
 *
 * Rules encoded here (R04 acceptance):
 *   - NEVER invent a cached value: unknown => 0, and `cachedReported` says whether
 *     the provider actually reported it (so callers never claim a "maximised" hit).
 *   - Distinguish structurally cacheable (cacheWrite > 0) from an actual hit
 *     (cached > 0). No fixed discount is applied anywhere.
 *   - input is reported exactly as the provider sent it; `inputIncludesCache`
 *     tells the caller whether `cached` is a SUBSET of `input` (OpenAI-style)
 *     or additional to it (Anthropic-style). Percentages must use the right base.
 */

/** Fields that mean "this provider reported a cache-hit count". */
function pickCached(raw) {
  if (!raw || typeof raw !== "object") return null;
  const candidates = [
    raw.cachedInputTokens, // AI SDK v6 (asLanguageModelUsage)
    raw.cachedTokens, // legacy v6 name
    raw.cacheReadInputTokens, // legacy v6 name
    raw.cached_tokens, // engine.js normalised shape (snake) — the
    // shape main.js:3514 badge consumes
    raw._cache_read, // engine.js Anthropic shim
    raw.cache_read_input_tokens, // Anthropic wire
    raw.prompt_tokens_details?.cached_tokens, // OpenAI wire
    raw.raw?.prompt_cache_hit_tokens, // DeepSeek native, survives in usage.raw
  ];
  for (const v of candidates) {
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return null;
}

/** Tokens WRITTEN to cache this turn (Anthropic cache_creation, OpenAI none). */
function pickCacheWrite(raw) {
  if (!raw || typeof raw !== "object") return null;
  const candidates = [
    raw.cacheWriteInputTokens,
    raw.cacheCreationInputTokens,
    raw.cache_write_tokens, // engine.js normalised shape (snake)
    raw._cache_write,
    raw.cache_creation_input_tokens,
  ];
  for (const v of candidates) {
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return null;
}

/** Anthropic's wire `input_tokens` EXCLUDES cache reads/writes; OpenAI/DeepSeek
 *  `prompt_tokens` INCLUDES cached. Same for v6 `inputTokens` when it mirrors the wire. */
function inputExcludesCache(raw) {
  if (!raw || typeof raw !== "object") return false;
  return (
    raw.input_tokens != null ||
    raw.cache_read_input_tokens != null ||
    raw.cache_creation_input_tokens != null ||
    raw._cache_read != null ||
    raw._cache_write != null
  );
}

/**
 * @param {object|null} raw provider usage in any shape we have seen
 * @returns {null|{input:number,output:number,total:number,cached:number,cacheWrite:number,
 *                 cachedReported:boolean,cacheWriteReported:boolean,inputIncludesCache:boolean,totalSource:string}}
 */
function normalizeUsage(raw) {
  if (!raw || typeof raw !== "object") return null;

  const input = firstNumber([raw.inputTokens, raw.prompt_tokens, raw.input_tokens]);
  const output = firstNumber([raw.outputTokens, raw.completion_tokens, raw.output_tokens]);
  const cachedHit = pickCached(raw);
  const cacheWriteHit = pickCacheWrite(raw);
  let cached = cachedHit == null ? 0 : cachedHit;
  const cacheWrite = cacheWriteHit == null ? 0 : cacheWriteHit;
  const excludes = inputExcludesCache(raw);

  // [P2-12 2026-10-24] Subset-semantics clamp: when input INCLUDES cached
  // (OpenAI/DeepSeek-style "prompt_tokens"), cached is a subset of input and
  // can never legitimately exceed it. Some OpenAI-compat providers (MiniMax
  // fleet probes) report cumulative counters — fleet stats showed 523% hit.
  // Clamp to input for those shapes. Anthropic-style shapes (input EXCLUDES
  // cache reads) keep the raw value: cached > input is legitimate there.
  if (!excludes && input != null && input > 0 && cached > input) {
    cached = input;
  }

  const wireTotal = firstNumber([raw.totalTokens, raw.total_tokens], null);
  let total;
  let totalSource;
  if (wireTotal != null) {
    total = wireTotal;
    totalSource = "provider";
  } else if (input == null && output == null) {
    total = 0;
    totalSource = "none";
  } else {
    // Anthropic-style input EXCLUDES cache tokens; count them or we under-report.
    total = (input || 0) + (output || 0) + (excludes ? cached + cacheWrite : 0);
    totalSource = "computed";
  }

  return {
    input: input || 0,
    output: output || 0,
    total,
    cached,
    cacheWrite,
    cachedReported: cachedHit != null,
    cacheWriteReported: cacheWriteHit != null,
    inputIncludesCache: !excludes,
    totalSource,
  };
}

/** Cache-hit percentage on the CORRECT base (never > 100). */
function cacheHitPct(u) {
  if (!u) return 0;
  const base = (u.input || 0) + (u.inputIncludesCache ? 0 : u.cached || 0);
  if (base <= 0) return 0;
  const pct = Math.round(((u.cached || 0) / base) * 100);
  return Math.max(0, Math.min(100, pct));
}

function firstNumber(list, fallback = null) {
  for (const v of list) if (typeof v === "number" && Number.isFinite(v)) return v;
  return fallback;
}

module.exports = {normalizeUsage, cacheHitPct};
