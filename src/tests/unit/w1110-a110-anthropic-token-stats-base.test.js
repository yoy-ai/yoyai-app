/**
 * W1110 A110 — Anthropic token-stats row must use the SAME inclusive prompt
 * base as the accounting path.
 *
 * Bug (pre-fix): src/ai/engine.js logged `prompt_tokens: data.usage.input_tokens`
 * (raw wire). Anthropic's wire input_tokens EXCLUDES cache_read/cache_creation,
 * so one request reported two different prompt sizes: accounting saw 49,415,
 * the JSONL saw 5. readCacheEfficiency() divides cached/prompt_tokens, so every
 * cached Anthropic turn tripped the "cached > prompt" ANOMALY counter and its
 * hit rate clamped to 100%. total_tokens was omitted entirely.
 */
const fs = require("fs");
const path = require("path");
const { normalizeUsage, cacheHitPct } = require("../../runtime/sdk/usage-normalize");

// [row 8.1 re-pin 2026-11-17] The Anthropic token-efficiency logging block moved
// from engine.js _callProvider to engine-provider-clamps.js on the row-8.0 carve.
const CLAMPS = path.join(__dirname, "..", "..", "ai", "engine-provider-clamps.js");

describe("W1110 A110 — Anthropic token-stats prompt base", () => {
  const wire = {
    input_tokens: 5, // wire: EXCLUDES cache
    output_tokens: 2,
    cache_read_input_tokens: 48210,
    cache_creation_input_tokens: 1200,
  };

  it("normaliser proves wire input is not the prompt size", () => {
    const u = normalizeUsage(wire);
    expect(u.inputIncludesCache).toBe(false);
    expect(u.input).toBe(5);
    expect(u.cached).toBe(48210);
    // inclusive prompt = input + cached + cacheWrite
    expect(u.input + u.cached + u.cacheWrite).toBe(49415);
    expect(u.total).toBe(49417);
  });

  it("hit percentage is clamped to the correct base (never 964200%)", () => {
    const u = normalizeUsage(wire);
    expect(cacheHitPct(u)).toBeGreaterThanOrEqual(0);
    expect(cacheHitPct(u)).toBeLessThanOrEqual(100);
    // the old raw division the fix removes
    expect(Math.round((u.cached / wire.input_tokens) * 100)).toBe(964200);
  });

  it("engine surface logs inclusive prompt, clamped pct and total_tokens", () => {
    const src = fs.readFileSync(CLAMPS, "utf8");
    const start = src.indexOf("// Token efficiency logging — Anthropic");
    expect(start).toBeGreaterThan(-1);
    const block = src.slice(start, start + 2200);
    // must NOT log the raw wire field as the prompt size
    expect(block).not.toMatch(/prompt_tokens:\s*data\.usage\.input_tokens/);
    // raw wire division for the percentage is gone
    expect(block).not.toMatch(/cacheRead\s*\/\s*data\.usage\.input_tokens/);
    // [beat 2324 re-pin 2026-11-22] P3-241's merge-text addition made prettier
    // rewrap the logging block, so the single-line regexes went red with ZERO
    // behaviour change — the inclusive base, clamped pct and total are all
    // still there (verified blob-level before this edit). Whitespace-tolerant
    // re-pin: same intent, now reformat-proof. Still pins the inclusive base
    // expression, the normaliser's clamped pct, and the total field.
    expect(block).toMatch(/const promptTokens = _usageNorm\s*\?\s*_usageNorm\.input/);
    expect(block).toMatch(/cacheHitPct\(_usageNorm\)/);
    expect(block).toMatch(/total_tokens: _usageNorm\s*\?\s*_usageNorm\.total/);
  });
});
