/**
 * w5b-zai.test.js — W5b m-579173a6 Z.AI GLM family tuning, wire-proven.
 *
 * Z.AI GLM (zai 29 models / zai-coding 3 models) runs the generic
 * OpenAI-compatible path. This unit adds the documented GLM-specific knob,
 * backed by docs.z.ai (audit v5.8.2 "coding-plan support per docs.z.ai"
 * 2026-09-16 + v5.9.1 "official Z.AI audit for GLM-5.3/Flash/FlashX",
 * retrieved 2026-10-23):
 *
 *  1. REGISTRY: GLM-4.5 and later are HYBRID reasoning models — CoT on by
 *     default, official switch body.thinking = {type:"enabled"|"disabled"}.
 *     Agent TOOL turns now pin {type:"enabled"} explicitly; chat turns stay
 *     absent (provider default; byte-identical guarantee).
 *  2. GATE: legacy GLM-4-series (glm-4/-plus/-air/-flash/-long/32b/4v) and
 *     the z1 dedicated reasoners are NOT hybrid — `thinking` is out of
 *     contract there and must never be sent.
 *  3. WIRE: zai + zai-coding tool turns carry thinking on the wire; legacy
 *     and no-tool turns do not; max_tokens stays unpinned (no wire evidence
 *     of a truncating server default — unlike DeepSeek's 4K).
 *  4. STREAM: GLM thinking arrives as delta.reasoning_content — captured
 *     provider-generically by W5a into result.reasoningText, fullText stays
 *     CoT-free (GLM shares the never-feed-back contract).
 *  5. WIRE (regression pin): the W3 cache contract holds for zai — split
 *     applied (auto mode), zero OpenAI-only cache params.
 *
 * No network, no API key: global.fetch is stubbed.
 */
/* eslint-disable no-undef */

const assert = require("node:assert");
/* eslint-disable no-undef */
// describe, it, beforeEach, afterEach come from vitest globals (vitest.config.js globals:true)
// (was require("node:test") — vitest cannot collect node:test suites)

const { buildTuningParams, getProviderTuning, zaiHybridThinkingModel } = require("../../ai/provider-tuning");
const { streamOpenAI } = require("../../ai/streaming");

// ── helpers (same fixtures as w5a-deepseek.test.js) ────────────────────────
// [DEBT dup-owner] jsonResponse had 12 byte-identical copies across src/tests;
// the owner now lives in ./helpers/json-response.js.
const { jsonResponse } = require("./helpers/json-response");
// [DEBT dup-owner] fixture trio single owner: ./helpers/engine-fixture.js
const { makeEngine, sseResponse, STATIC_PROMPT, TOOLS } = require("./helpers/engine-fixture");


// ── 1. registry + gate ─────────────────────────────────────────────────────
describe("W5b registry — provider-tuning.js Z.AI entries", () => {
  it("zai + zai-coding carry the hybrid-thinking switch (tool turns ON)", () => {
    for (const p of ["zai", "zai-coding"]) {
      const t = getProviderTuning(p);
      assert.ok(t, `${p} must have a tuning entry`);
      assert.deepStrictEqual(t.thinking, { toolTurns: "enabled" }, `${p}: docs.z.ai official switch`);
      assert.strictEqual(t.maxTokens, undefined, `${p}: NOT pinned — no wire evidence of a truncating default`);
      assert.strictEqual(t.toolTurnTemperature, undefined, `${p}: no official tool-turn temperature guidance found`);
    }
  });

  it("hybrid gate: GLM-4.5+/4.6/4.7/5.x (incl. v/flash/flashx/turbo) pass; legacy GLM-4 & z1 are rejected", () => {
    const hybrid = [
      "glm-5.3",
      "glm-5.3-flash",
      "glm-5.3-flashx",
      "glm-5.2",
      "glm-5.1",
      "glm-5",
      "glm-5-turbo",
      "glm-5v-turbo",
      "glm-4.7",
      "glm-4.7-flash",
      "glm-4.7-flashx",
      "glm-4.6",
      "glm-4.6v",
      "glm-4.6v-flash",
      "glm-4.5",
      "glm-4.5-x",
      "glm-4.5-air",
      "glm-4.5-airx",
      "glm-4.5-flash",
      "glm-4.5v",
    ];
    for (const m of hybrid) {
      assert.strictEqual(zaiHybridThinkingModel(m), true, `${m} is a hybrid reasoning model`);
    }
    const legacy = [
      "glm-4",
      "glm-4-plus",
      "glm-4-air",
      "glm-4-flash",
      "glm-4-long",
      "glm-4v-plus",
      "glm-4-32b-0414-128k",
      "glm-z1-32b",
      "cosyvoice-3",
    ];
    for (const m of legacy) {
      assert.strictEqual(zaiHybridThinkingModel(m), false, `${m} is out of contract for body.thinking`);
    }
    assert.strictEqual(zaiHybridThinkingModel(undefined), false);
    assert.strictEqual(zaiHybridThinkingModel(null), false);
  });

  it("buildTuningParams: tool turns get thinking ON; chat turns / legacy models / untuned providers stay byte-identical", () => {
    assert.deepStrictEqual(
      buildTuningParams("zai", "glm-5.3", true),
      // W6 refresh (2026-10-23 docs.z.ai): GLM-5.2+ tool turns also pin
      // reasoning_effort "high" — default max over-deliberates agent rounds.
      { thinking: { type: "enabled" }, reasoning_effort: "high" },
      "tool turn pins the docs.z.ai switch ON",
    );
    assert.deepStrictEqual(
      buildTuningParams("zai-coding", "glm-5.3-flashx", true),
      // W6 refresh (2026-10-23 docs.z.ai): GLM-5.2+ tool turns also pin
      // reasoning_effort "high" — default max over-deliberates agent rounds.
      { thinking: { type: "enabled" }, reasoning_effort: "high" },
    );
    assert.deepStrictEqual(buildTuningParams("zai", "glm-5.3", false), {}, "chat turn keeps the provider default");
    assert.deepStrictEqual(buildTuningParams("zai", "glm-4-plus", true), {}, "legacy GLM-4 never sees the field");
    assert.deepStrictEqual(
      buildTuningParams("zai", "glm-z1-32b", true),
      {},
      "z1 is a dedicated reasoner — field out of contract",
    );
    assert.deepStrictEqual(buildTuningParams("groq", "llama-x", true), {}, "untuned provider byte-identical");
  });
});

// ── 2. wire level ──────────────────────────────────────────────────────────
describe("W5b wire — Z.AI GLM request body", () => {
  let originalFetch;
  let captured;

  beforeEach(() => {
    originalFetch = global.fetch;
    captured = null;
    global.fetch = async (_url, init) => {
      captured = JSON.parse(init.body);
      return jsonResponse({
        choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 2 },
      });
    };
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('zai TOOL turn (glm-5.3): thinking {type:"enabled"} on the wire, max_tokens unpinned', async () => {
    const engine = makeEngine();
    await engine._callOpenAICompatible(
      "sk-test",
      "glm-5.3",
      "zai",
      [
        { role: "system", content: STATIC_PROMPT },
        { role: "user", content: "hi" },
      ],
      TOOLS,
      30000,
    );
    assert.deepStrictEqual(captured.thinking, { type: "enabled" }, "agent tool turns think explicitly");
    assert.strictEqual(captured.max_tokens, undefined, "no wire evidence of a truncating default — leave to the model");
    assert.strictEqual(captured.tool_choice, "auto");
  });

  it("zai-coding TOOL turn (glm-5.3-flashx): same switch — Coding Plan endpoint contract", async () => {
    const engine = makeEngine();
    await engine._callOpenAICompatible(
      "sk-test",
      "glm-5.3-flashx",
      "zai-coding",
      [
        { role: "system", content: STATIC_PROMPT },
        { role: "user", content: "hi" },
      ],
      TOOLS,
      30000,
    );
    assert.deepStrictEqual(captured.thinking, { type: "enabled" });
  });

  it("zai legacy glm-4-plus TOOL turn: NO thinking field (out of contract, no 400 risk)", async () => {
    const engine = makeEngine();
    await engine._callOpenAICompatible(
      "sk-test",
      "glm-4-plus",
      "zai",
      [
        { role: "system", content: STATIC_PROMPT },
        { role: "user", content: "hi" },
      ],
      TOOLS,
      30000,
    );
    assert.strictEqual(captured.thinking, undefined, "legacy GLM-4 series must stay byte-identical");
  });

  it("zai NO-tool turn (glm-5.3): thinking absent — the provider decides when to think for prose", async () => {
    const engine = makeEngine();
    await engine._callOpenAICompatible(
      "sk-test",
      "glm-5.3",
      "zai",
      [
        { role: "system", content: STATIC_PROMPT },
        { role: "user", content: "hi" },
      ],
      [],
      30000,
    );
    assert.strictEqual(captured.thinking, undefined);
  });

  it("regression pin: W3 cache contract holds — split applied, ZERO OpenAI cache params", async () => {
    const engine = makeEngine();
    const dynamicSystem = STATIC_PROMPT + "\n## MEMORY RECALL\n\n- fresh memory this turn\n- Timestamp: now";
    await engine._callOpenAICompatible(
      "sk-test",
      "glm-5.3",
      "zai",
      [
        { role: "system", content: dynamicSystem },
        { role: "user", content: "hi" },
      ],
      TOOLS,
      30000,
    );
    assert.strictEqual(captured.prompt_cache_key, undefined, "OpenAI-only param must never reach api.z.ai");
    assert.strictEqual(captured.prompt_cache_retention, undefined, "OpenAI-only param must never reach api.z.ai");
    const msgs = captured.messages;
    assert.strictEqual(msgs[0].content, STATIC_PROMPT + "\n", "byte-stable static prefix at messages[0] (auto cache)");
    assert.ok(msgs[1].content.startsWith("## MEMORY RECALL"), "dynamic tail relocated before the user message");
  });
});

// ── 3. GLM thinking stream ─────────────────────────────────────────────────
describe("W5b stream — GLM hybrid thinking via reasoning_content", () => {
  it("GLM CoT streams into reasoningText; fullText stays CoT-free (never fed back as history)", async () => {
    const chunks = [
      'data: {"choices":[{"delta":{"reasoning_content":"<think>step 1: parse"}}]}\n\n',
      'data: {"choices":[{"delta":{"reasoning_content":" step 2: plan"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"Answer is 42"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
      "data: [DONE]\n\n",
    ];
    const result = await streamOpenAI(sseResponse(chunks), () => {}, null, null);
    assert.strictEqual(result.reasoningText, "<think>step 1: parse step 2: plan");
    assert.strictEqual(result.fullText, "Answer is 42");
    assert.ok(!result.fullText.includes("<think>"), "CoT must never leak into history-persisted fullText");
  });
});
