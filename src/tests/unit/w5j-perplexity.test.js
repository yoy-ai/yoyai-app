/**
 * w5j-perplexity.test.js — W5j m-579173a6 Perplexity, evidence pass
 * 2026-10-23 (docs.perplexity.ai llms.txt → agent-api/models.md,
 * migrate-from-sonar/overview, migrate-from-sonar/how-to,
 * api-reference/gateway-chat-completions-post — all read live):
 *
 *  1. SUNSET: official migrate page states "Sonar Chat Completions support
 *     ended on September 27, 2026. Synchronous and streaming requests keep
 *     working: they are being reformulated as Agent API requests". Async is
 *     dead. Our sync+stream transport therefore still holds — and NO async
 *     code path may be added for this provider.
 *  2. REGISTRY ROT: 5 of the 6 registry models are GONE from the official
 *     catalog (only `perplexity/sonar` appears in agent-api/models.md).
 *     sonar-pro / sonar-reasoning / sonar-reasoning-pro / sonar-deep-research
 *     / r1-1776 all have ZERO hits. W6 reconciliation item — NOT silently
 *     deleted here.
 *  3. 400-GUARD: the OpenAI-schema surface rejects unsupported params with a
 *     400 naming the parameter (seed, logit_bias, top_logprobs, functions,
 *     function_call, modalities, audio, prediction, web_search_options,
 *     moderation, verbosity + any unrecognized top-level field). None may be
 *     pinned — documented-absence entry (W5f precedent).
 *  4. TOOL LOOP: registry marks toolCalling:false on all six models, so
 *     Perplexity must stay OUT of TOOL_PROVIDERS_OPENAI.
 */
"use strict";
const assert = require("node:assert");
/* eslint-disable no-undef */
// describe, it come from vitest globals (vitest.config.js globals:true)
// (was require("node:test") — vitest cannot collect node:test suites)

const { PROVIDER_TUNING, getProviderTuning, buildTuningParams } = require("../../ai/provider-tuning");
const helpers = require("../../ai/engine-helpers");
const cacheProfiles = require("../../ai/provider-cache-profiles");

const PPLX = "perplexity";

const FORBIDDEN_PARAMS = [
  "seed",
  "logit_bias",
  "top_logprobs",
  "functions",
  "function_call",
  "modalities",
  "audio",
  "prediction",
  "web_search_options",
  "moderation",
  "verbosity",
];

describe("[W5j] Perplexity tuning entry", () => {
  it("has an explicit entry", () => {
    assert.ok(PROVIDER_TUNING[PPLX], "missing perplexity entry");
    assert.ok(getProviderTuning(PPLX));
  });

  it("is documented-absence — every fact is recorded, nothing pinned", () => {
    const t = PROVIDER_TUNING[PPLX];
    assert.strictEqual(t.defaultsVerified.reasoningEffort, "provider-default");
    assert.strictEqual(t.defaultsVerified.maxTokens, "compat-rename");
    assert.strictEqual(t.defaultsVerified.n, "1-only");
    assert.strictEqual(t.defaultsVerified.cache, "no-cache-params-legacy");
    assert.strictEqual(t.defaultsVerified.tools, "not-a-tool-provider");
    // no wire pins of any kind
    assert.strictEqual(t.toolTurnReasoningEffort, undefined);
    assert.strictEqual(t.toolTurnTemperature, undefined);
    assert.strictEqual(t.preservedThinking, undefined);
    assert.strictEqual(t.streamOptionsIncludeUsage, undefined);
    assert.strictEqual(t.hybridSwitch, undefined);
  });

  it("buildTuningParams returns an empty object (no params injected)", () => {
    const params = buildTuningParams(PPLX, { isToolTurn: true, model: "sonar" });
    assert.deepStrictEqual(params, {});
  });

  it("never emits any 400-rejected parameter under any turn shape", () => {
    const shapes = [
      { isToolTurn: true, model: "sonar", stream: true },
      { isToolTurn: false, model: "sonar-pro", stream: false },
      { isToolTurn: true, model: "sonar-reasoning-pro", reasoning: true },
    ];
    for (const shape of shapes) {
      const params = buildTuningParams(PPLX, shape);
      for (const bad of FORBIDDEN_PARAMS) {
        assert.strictEqual(params[bad], undefined, `${bad} must never be sent to Perplexity (official 400 list)`);
      }
      assert.strictEqual(params.n, undefined, "n is default-1-only — never pinned");
      assert.strictEqual(params.presence_penalty, undefined);
      assert.strictEqual(params.frequency_penalty, undefined);
      assert.strictEqual(params.max_tokens, undefined, "no truncating default → absence pin");
    }
  });
});

describe("[W5j] Perplexity transport", () => {
  it("endpoint stays the sync chat-completions surface (Sonar sunset note)", () => {
    assert.strictEqual(helpers.ENDPOINTS[PPLX], "https://api.perplexity.ai/chat/completions");
  });

  it("is NOT a tool-loop provider (registry toolCalling:false on all 6)", () => {
    assert.strictEqual(
      helpers.TOOL_PROVIDERS_OPENAI.includes(PPLX),
      false,
      "Perplexity must stay on the non-tool path until a live key proves the contract",
    );
  });

  it("cache profile stays CACHE_NONE (no cache params on the legacy surface)", () => {
    assert.strictEqual(cacheProfiles.providerCacheMode(PPLX), cacheProfiles.CACHE_NONE);
    assert.strictEqual(cacheProfiles.shouldSplitForCache(PPLX), false);
    assert.strictEqual(cacheProfiles.supportsExplicitCacheParams(PPLX), false);
    assert.strictEqual(cacheProfiles.supportsCacheKeyHint(PPLX), false);
  });
});
