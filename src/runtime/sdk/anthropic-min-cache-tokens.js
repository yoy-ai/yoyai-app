// anthropic-min-cache-tokens.js — extracted from agent.js static _anthropicMinCacheTokens (AME C253 knife-W).
// Anthropic model -> minimum cacheable prompt tokens (shorter prompts are silently NOT cached
// even when cache_control is set):
//   512  : Opus 5 / Opus 5.5 / Fable 5/5.1 / Mythos 5/5.1
//   1024 : Sonnet 5 / Sonnet 4.6 / 4.5 / Opus 4.8 / 4 / 4.1 · unknown (safe default)
//   2048 : Opus 4.7 / Mythos Preview / Haiku 3.5
//   4096 : Haiku 4.5 / Opus 4.6 / Opus 4.5
// Pure function, zero deps. Tests: src/tests/unit/cache-provider-options.test.js
function anthropicMinCacheTokens(modelName) {
  const m = String(modelName || "").toLowerCase();
  // [W1110 2026-11-10] BOTH id orders must match. Anthropic's canonical ids are
  // VERSION-FIRST ("claude-3-5-haiku-20241022", "claude-4-5-haiku"), but the
  // original patterns only matched FAMILY-FIRST ("claude-haiku-3-5", the
  // in-app label form). Result: the canonical ids fell through to the 1024
  // default — wrong in both directions, and silently so:
  //   claude-3-5-haiku-…  → 1024 (table says 2048) ⇒ marker on a 1024–2048
  //                          token prompt that Anthropic refuses to cache
  //   claude-4-5-haiku    → 1024 (table says 4096) ⇒ same, 4x early
  // YOY ships claude-haiku-4-5-* today (already matched); these guards keep a
  // user-typed version-first id from silently degrading the cache decision.
  if (/haiku-4[.-]5|4[.-]5-haiku|opus-4[.-]6|opus-4[.-]5/.test(m)) return 4096;
  if (/opus-4[.-]7|mythos-preview|haiku-3[.-]5|3[.-]5-haiku/.test(m)) return 2048;
  if (/opus-5|fable|mythos-5/.test(m)) return 512;
  return 1024; // Sonnet 5 / 4.6 / 4.5 · Opus 4.8 / 4 / 4.1 · Sonnet 4 · unknown
}

// [W1110 2026-11-10] Token minimum → cheap CHARACTER gate, so hot-path callers
// can decide "would Anthropic cache this at all?" without running a tokenizer.
// 4 chars/token is Anthropic's own English-prose rule of thumb and is the exact
// estimate the SDK lane already uses in history-cache-breakpoint.js
// (`minTokens * 4`) — keeping ONE number for both lanes is the point of this
// export: the raw-HTTP lane (ai/provider-adapters.callAnthropic) used a flat
// 200-char gate with the comment "Anthropic minimum cacheable block", which is
// ~20x too low (200 chars ≈ 50 tokens vs 512–4096 tokens real). A marker on a
// block below the family minimum is silently ignored by Anthropic, so the lane
// believed it was caching while getting a 0% hit rate.
const CHARS_PER_TOKEN_EST = 4;

function anthropicMinCacheChars(modelName) {
  return anthropicMinCacheTokens(modelName) * CHARS_PER_TOKEN_EST;
}

module.exports = { anthropicMinCacheTokens, anthropicMinCacheChars, CHARS_PER_TOKEN_EST };
