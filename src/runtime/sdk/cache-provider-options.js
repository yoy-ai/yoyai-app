// cache-provider-options.js — extracted from agent.js static _buildCacheOptions (AME C252 knife-V).
// Anthropic -> call-level cacheControl (system prompt block); OpenAI -> promptCacheKey routing
// hint (@ai-sdk/openai v2+); others -> undefined (ZAI/DeepSeek/Groq/compat do implicit prefix
// caching; sending unknown params risks 400 on OpenAI-compatible endpoints).
// Pure module: zero agent deps — route key comes from ./cache-route-key (C251 knife-U).
const { cacheRouteKey } = require("./cache-route-key");
const { anthropicMinCacheTokens } = require("./anthropic-min-cache-tokens");

// Anthropic publishes a MINIMUM cacheable prefix length per model family
// (512/1024/2048/4096 tokens). A cache_control marker on a shorter block is
// silently ignored — the request pays full price, no cache is written.
// ~4 chars/token is the standard English+code estimate used across this repo.
const CHARS_PER_TOKEN = 4;

function buildCacheOptions(provider, systemPrompt, modelName) {
  const opts = {};
  if (provider === "anthropic") {
    // [W8 2026-11-04] Was a flat `length > 1000` chars (~250 tokens) — far
    // below every Anthropic floor, so short prompts shipped a marker that did
    // nothing and Opus/Haiku (4096-token floor) shipped one for prompts that
    // were never cacheable. Gate on the MODEL's real floor instead.
    const floorTokens = anthropicMinCacheTokens(modelName);
    const floorChars = floorTokens * CHARS_PER_TOKEN;
    if (systemPrompt && systemPrompt.length >= floorChars) {
      opts.anthropic = { cacheControl: { type: "ephemeral" } };
    }
  } else if (provider === "openai") {
    const key = cacheRouteKey(systemPrompt);
    if (key) opts.openai = { promptCacheKey: key };
  }
  return Object.keys(opts).length ? opts : undefined;
}

module.exports = { buildCacheOptions, CHARS_PER_TOKEN };
