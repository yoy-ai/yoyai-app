/**
 * w5k-ollama.test.js — W5k m-579173a6 Ollama (local), evidence pass
 * 2026-10-23 (docs.ollama.com/api/openai-compatibility.md +
 * ollama/ollama docs/api.md, both read live):
 *
 *  1. TRANSPORT: /v1/chat/completions is an OpenAI-COMPATIBLE SUBSET. The
 *     official supported-request-fields matrix accepts model, messages,
 *     frequency_penalty, presence_penalty, response_format, seed, stop,
 *     stream, stream_options.include_usage, temperature, top_p, max_tokens,
 *     tools, reasoning_effort, reasoning.effort.
 *  2. UNSUPPORTED on that surface (must never ride our wire): tool_choice,
 *     logit_bias, user, n, logprobs. Image content takes BASE64 only —
 *     "Image URL" is explicitly unchecked.
 *  3. TOOL LOOP: `tools` IS supported officially but ollama sat on the
 *     keyless fallback path → local models could never run a tool loop.
 *     Wired in here; tool_choice is dropped for this provider because it is
 *     unsupported.
 *  4. W6 FLAG: num_ctx / keep_alive are NATIVE-ONLY (/api/chat), so the
 *     request carries no num_ctx and the registry's 128K contextWindow is
 *     not what the server actually serves (server default, typically 4096).
 */
"use strict";
const assert = require("node:assert");
/* eslint-disable no-undef */
// describe, it come from vitest globals (vitest.config.js globals:true)
// (was require("node:test") — vitest cannot collect node:test suites)

const { PROVIDER_TUNING, getProviderTuning, buildTuningParams } = require("../../ai/provider-tuning");
const helpers = require("../../ai/engine-helpers");
const cacheProfiles = require("../../ai/provider-cache-profiles");

const OLL = "ollama";
const UNSUPPORTED = ["tool_choice", "logit_bias", "user", "n", "logprobs"];

describe("[W5k] Ollama tuning entry", () => {
  it("has an explicit entry", () => {
    assert.ok(PROVIDER_TUNING[OLL], "missing ollama entry");
    assert.ok(getProviderTuning(OLL));
  });

  it("records the official unsupported-field matrix", () => {
    const t = PROVIDER_TUNING[OLL];
    assert.strictEqual(t.defaultsVerified.toolChoice, "unsupported");
    assert.strictEqual(t.defaultsVerified.imageInput, "base64-only");
    assert.strictEqual(t.defaultsVerified.n, "unsupported");
    assert.strictEqual(t.defaultsVerified.logitBias, "unsupported");
    assert.strictEqual(t.defaultsVerified.user, "unsupported");
    assert.strictEqual(t.defaultsVerified.keepAlive, "native-only");
    assert.strictEqual(t.defaultsVerified.contextWindow, "server-num-ctx");
    assert.strictEqual(t.defaultsVerified.cache, "auto-prefix");
  });

  it("declares suppressToolChoice (official [ ] tool_choice)", () => {
    assert.strictEqual(PROVIDER_TUNING[OLL].suppressToolChoice, true);
  });

  it("pins nothing on the wire", () => {
    assert.strictEqual(PROVIDER_TUNING[OLL].toolTurnReasoningEffort, undefined);
    assert.strictEqual(PROVIDER_TUNING[OLL].toolTurnTemperature, undefined);
    assert.strictEqual(PROVIDER_TUNING[OLL].streamOptionsIncludeUsage, undefined);
    assert.deepStrictEqual(buildTuningParams(OLL, "llama3.3:70b", true, true), {});
  });

  it("never emits an officially unsupported field", () => {
    for (const shape of [
      { isToolTurn: true, stream: true },
      { isToolTurn: false, stream: false },
    ]) {
      const params = buildTuningParams(OLL, "llama3.3:70b", shape.isToolTurn, shape.stream);
      for (const bad of UNSUPPORTED) {
        assert.strictEqual(params[bad], undefined, `${bad} is officially unsupported by Ollama`);
      }
    }
  });
});

describe("[W5k] Ollama transport wiring", () => {
  it("endpoint stays the local /v1 surface", () => {
    assert.strictEqual(helpers.ENDPOINTS[OLL], "http://localhost:11434/v1/chat/completions");
  });

  it("is now a tool-loop provider (tools officially supported)", () => {
    assert.ok(
      helpers.TOOL_PROVIDERS_OPENAI.includes(OLL),
      "ollama must be in the OpenAI tool loop — /v1 officially supports tools",
    );
  });

  it("does NOT declare explicit cache params (W3 auto mode held)", () => {
    assert.strictEqual(cacheProfiles.providerCacheMode(OLL), cacheProfiles.CACHE_AUTO);
    assert.strictEqual(cacheProfiles.supportsExplicitCacheParams(OLL), false);
    assert.strictEqual(cacheProfiles.supportsCacheKeyHint(OLL), false);
  });

  it("tool_choice suppression is consumed by the engine", () => {
    const fs = require("node:fs");
    const path = require("node:path");
    // [AME body-assembly wave] the compat body moved out of engine.js into
    // provider-adapters.js; the suppression itself is unchanged, so the pin now
    // reads the file that owns it (engine.js is checked for a stray second copy).
    const src = fs.readFileSync(path.join(__dirname, "../../ai/provider-adapters.js"), "utf8");
    assert.ok(
      /getProviderTuning\(provider\)\?\.suppressToolChoice/.test(src),
      "engine must delete body.tool_choice when the provider declares suppressToolChoice",
    );
    const engineSrc = fs.readFileSync(path.join(__dirname, "../../ai/engine.js"), "utf8");
    assert.ok(
      !/body\.tool_choice\s*=/.test(engineSrc),
      "engine.js must not build tool_choice itself — one assembly site only",
    );
  });
});
