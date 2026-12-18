/**
 * Cache route key — extracted from SDKAgent static (AME C251 knife-U).
 * Verbatim body from agent.js _cacheRouteKey L624-632; pure function (crypto only).
 * Route key = md5 of the STATIC prompt head (first 4KB = SOUL/IDENTITY/rules).
 * The dynamic QUERY-AWARE tail (timestamps etc.) lives past the head, so the
 * key is byte-stable across turns — OpenAI prompt_cache_key routing hint
 * (shard affinity, not exact match). Tests: src/tests/unit/cache-provider-options.test.js
 */
function cacheRouteKey(systemPrompt) {
  try {
    const head = String(systemPrompt || "").slice(0, 4096);
    if (!head) return undefined;
    return require("crypto").createHash("md5").update(head, "utf8").digest("hex");
  } catch {
    return undefined;
  }
}

module.exports = { cacheRouteKey };
