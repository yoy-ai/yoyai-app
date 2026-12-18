/**
 * R04-F001/F002 regression: ONE usage normaliser for all providers.
 *
 * WHY: five different cache chains coexisted. The UI badge chain omitted
 * cachedInputTokens (the real AI SDK v6 field) and DeepSeek's native
 * prompt_cache_hit_tokens, so genuine cache hits displayed as 0%. Anthropic
 * turns computed total = input + output, but Anthropic's wire input_tokens
 * EXCLUDES cache_read/cache_creation -> total under-counted.
 *
 * RULES LOCKED HERE (R04 acceptance):
 *   - never invent a cached value; unknown => 0 AND cachedReported=false
 *   - distinguish cacheWrite (structurally cacheable) from cached (real hit)
 *   - percent must use the correct base (never >100)
 *   - provider-reported total is trusted; otherwise computed honestly
 */
const { describe, test, expect } = globalThis;
const path = require("path");
const { normalizeUsage, cacheHitPct } = require(path.join(__dirname, "../../runtime/sdk/usage-normalize.js"));

describe("R04-F001/F002 usage normaliser", () => {
  test("AI SDK v6 shape: cachedInputTokens is picked up", () => {
    const u = normalizeUsage({ inputTokens: 1000, outputTokens: 200, totalTokens: 1200, cachedInputTokens: 800 });
    expect(u.cached).toBe(800);
    expect(u.cachedReported).toBe(true);
    expect(u.total).toBe(1200);
    expect(u.totalSource).toBe("provider");
    expect(cacheHitPct(u)).toBe(80);
  });

  test("OpenAI wire: prompt_tokens INCLUDES cached -> pct base is input", () => {
    const u = normalizeUsage({
      prompt_tokens: 1000,
      completion_tokens: 100,
      total_tokens: 1100,
      prompt_tokens_details: { cached_tokens: 500 },
    });
    expect(u.cached).toBe(500);
    expect(u.inputIncludesCache).toBe(true);
    expect(cacheHitPct(u)).toBe(50);
  });

  test("Anthropic wire: input_tokens EXCLUDES cache -> total adds cache, pct base adds too", () => {
    const u = normalizeUsage({
      input_tokens: 100,
      output_tokens: 50,
      cache_read_input_tokens: 900,
      cache_creation_input_tokens: 200,
    });
    expect(u.cached).toBe(900);
    expect(u.cacheWrite).toBe(200);
    expect(u.inputIncludesCache).toBe(false);
    expect(u.total).toBe(1250); // 100 + 50 + 900 + 200 — the old code said 150
    expect(u.totalSource).toBe("computed");
    expect(cacheHitPct(u)).toBe(90); // 900 / (100+900)
  });

  test("DeepSeek native: prompt_cache_hit_tokens survives in usage.raw", () => {
    const u = normalizeUsage({ inputTokens: 400, outputTokens: 40, raw: { prompt_cache_hit_tokens: 300 } });
    expect(u.cached).toBe(300);
    expect(u.cachedReported).toBe(true);
    expect(cacheHitPct(u)).toBe(75);
  });

  test("never invents a cached value; unknown stays unknown", () => {
    const u = normalizeUsage({ prompt_tokens: 10, completion_tokens: 5 });
    expect(u.cached).toBe(0);
    expect(u.cachedReported).toBe(false);
    expect(cacheHitPct(u)).toBe(0);
    expect(normalizeUsage(null)).toBe(null);
    expect(normalizeUsage(undefined)).toBe(null);
  });

  test("structurally cacheable (write only) is not reported as a hit", () => {
    const u = normalizeUsage({ input_tokens: 10, output_tokens: 2, cache_creation_input_tokens: 500 });
    expect(u.cacheWrite).toBe(500);
    expect(u.cacheWriteReported).toBe(true);
    expect(u.cached).toBe(0);
    expect(cacheHitPct(u)).toBe(0);
  });

  test("percent is clamped and never divides by zero", () => {
    expect(cacheHitPct(normalizeUsage({ inputTokens: 0, outputTokens: 0, cachedInputTokens: 5 }))).toBe(0);
    expect(cacheHitPct(normalizeUsage({ prompt_tokens: 10, cached_tokens: 999 }))).toBe(100);
    expect(cacheHitPct(null)).toBe(0);
  });

  test("legacy engine shims (_cache_read/_cache_write) still recognised", () => {
    const u = normalizeUsage({ input_tokens: 20, output_tokens: 5, _cache_read: 80, _cache_write: 40 });
    expect(u.cached).toBe(80);
    expect(u.cacheWrite).toBe(40);
  });
});
