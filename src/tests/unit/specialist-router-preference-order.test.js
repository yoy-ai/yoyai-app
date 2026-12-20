/**
 * specialist-router-preference-order.test.js — pins the user's API-key preference order
 * for the specialist-router fallback (Priority 2 of resolveType3).
 *
 * DEFECT (found 2026-12-16 while auditing how a chat model WITHOUT a capability —
 * e.g. vision — is served):
 *   resolveType3 Priority 2 sorted the user's saved-key providers by PROVIDER_POPULARITY
 *   (`sortByPopularity`), so a user whose 1st preference could not serve the capability
 *   got OpenAI/Google (popular) instead of their own 2nd preference. The renderer's
 *   skDetectAuto already follows apiKeys order (#5183); the router must agree.
 *
 * CONTRACT: for a capability the current chat provider cannot serve, the first saved
 * provider in the user's apiKeys order that CAN serve it wins. Popularity only orders
 * providers the apiKeys list does not mention.
 */
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");

const R = require(path.resolve(__dirname, "../../ai/specialist-router.js"));

test("vision fallback follows the user's api-key preference order, not provider popularity", () => {
  // User order: perplexity (no vision models) -> deepseek -> openai.
  // Popularity order would pick openai (popularity #1) before deepseek (#7).
  const apiKeys = [
    { provider: "perplexity", key: "k-perp" },
    { provider: "deepseek", key: "k-ds" },
    { provider: "openai", key: "k-oa" },
  ];
  const res = R._resolveType3("vision", { currentProvider: "perplexity", apiKeys });
  assert.ok(res, "resolution must not be null");
  assert.strictEqual(
    res.provider,
    "deepseek",
    "user's 2nd preference (deepseek) must beat popularity #1 (openai); got " + res.provider,
  );
  assert.strictEqual(res.source, "saved-key-fallback");
});

test("chat provider that CAN serve the capability still wins (Priority 1 unchanged)", () => {
  const apiKeys = [
    { provider: "deepseek", key: "k-ds" },
    { provider: "openai", key: "k-oa" },
  ];
  const res = R._resolveType3("vision", { currentProvider: "deepseek", apiKeys });
  assert.ok(res);
  assert.strictEqual(res.provider, "deepseek");
  assert.strictEqual(res.source, "chat-provider-first");
});

test("a provider without a saved key is never returned by the fallback", () => {
  const apiKeys = [
    { provider: "perplexity", key: "k-perp" },
    { provider: "deepseek", key: "k-ds" },
  ];
  const res = R._resolveType3("vision", { currentProvider: "perplexity", apiKeys });
  assert.ok(res);
  assert.strictEqual(res.provider, "deepseek");
  assert.strictEqual(res.apiKey, "k-ds");
});

// [w1224 2026-12-19] implementation-aware filter — the registry lists models
// the executor cannot call (zhipu cgview-4 image / cogvideox-3 video have no
// method). Auto-routing must skip those providers, not dead-end on them.
test("[w1224] image_generation never routes to an unimplemented provider (zhipu cogview)", () => {
  const apiKeys = [
    { provider: "zai-coding", key: "k-zai" },
    { provider: "openai", key: "k-oa" },
  ];
  const res = R._resolveType3("image_generation", { currentProvider: "zai-coding", apiKeys });
  assert.ok(res, "resolution must not be null");
  assert.notStrictEqual(res.provider, "zhipu", "zhipu has no image implementation — must be skipped");
  assert.strictEqual(res.provider, "openai");
});

test("[w1224] video_generation never routes to zhipu cogvideox", () => {
  const apiKeys = [
    { provider: "zai-coding", key: "k-zai" },
    { provider: "openai", key: "k-oa" },
  ];
  const res = R._resolveType3("video_generation", { currentProvider: "zai-coding", apiKeys });
  assert.ok(res);
  assert.notStrictEqual(res.provider, "zhipu");
});
