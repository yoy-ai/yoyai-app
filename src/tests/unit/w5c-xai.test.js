/**
 * w5c-xai.test.js — W5c m-579173a6 xAI Grok tuning, wire-proven.
 *
 * xAI Grok (x-ai, 13 registry models incl. grok-3/4.5/4.6/4.7) runs the
 * generic OpenAI-compatible path. This unit pins the docs.x.ai (now branded
 * SpaceXSI) contract, live-verified 2026-10-23 against the OFFICIAL
 * openapi.json ChatRequest schema + the reasoning & function-calling
 * guides:
 *
 *  1. REGISTRY: x-ai entry carries toolTurnReasoningEffort "low" plus
 *     defaultsVerified pins (parallel tool calls / Live Search) that add NO
 *     params by design — absent = officially optimal.
 *  2. GATE: grokReasoningEffortModel() — grok-4.5/4.6/4.7 (and future 5+)
 *     are in contract for reasoning_effort on /v1/chat/completions;
 *     grok-3/grok-2/grok-4(.20)/4.1-fast/code-fast/build are NOT (unknown-
 *     param 400 risk). Grok 4/4.1 were retired from the API 2026-05-15.
 *  3. WIRE: grok-4.7 tool turns carry reasoning_effort:"low" (official
 *     effort table: low = "latency-sensitive agentic use and simple tool
 *     calling"; default "high" over-deliberates the decisive loop).
 *     grok-3 tool turns and chat turns stay byte-identical.
 *  4. WIRE (absence pins): parallel_tool_calls must stay ABSENT (schema
 *     default true — the OPPOSITE of OpenAI; sending true is noise),
 *     search_parameters / web_search_options must stay ABSENT (Live Search
 *     is opt-in and BILLED — web search is YOY's tool-loop decision), and
 *     max_tokens must stay ABSENT (officially DEPRECATED; no truncating
 *     server default → never send it or max_completion_tokens).
 *  5. WIRE (regression pin): the W3 cache contract holds for x-ai — split
 *     applied (auto mode), zero OpenAI-only cache params.
 *  6. DeepSeek is untouched by the grok gate (same param name, no model
 *     split — whole platform accepts reasoning_effort).
 *
 * No network, no API key: global.fetch is stubbed.
 */
/* eslint-disable no-undef */

const assert = require("node:assert");
/* eslint-disable no-undef */
// describe, it, beforeEach, afterEach come from vitest globals (vitest.config.js globals:true)
// (was require("node:test") — vitest cannot collect node:test suites)

const { buildTuningParams, getProviderTuning, grokReasoningEffortModel } = require("../../ai/provider-tuning");
// [DEBT dup-owner] fixture trio single owner: ./helpers/engine-fixture.js
const { makeEngine, STATIC_PROMPT, TOOLS } = require("./helpers/engine-fixture");
// jsonResponse: owner lives in ./helpers/json-response.js (dup-owner debt w5c; was byte-identical local copy).
const { jsonResponse } = require("./helpers/json-response");

// ── 1. registry + gate ─────────────────────────────────────────────────────
describe("W5c registry — provider-tuning.js x-ai entry", () => {
  it("x-ai carries the tool-turn reasoning-effort pin + absence pins that add no params", () => {
    const t = getProviderTuning("x-ai");
    assert.ok(t, "x-ai must have a tuning entry");
    assert.strictEqual(
      t.toolTurnReasoningEffort,
      "low",
      "official effort table: low = latency-sensitive agentic tool calling",
    );
    assert.deepStrictEqual(
      t.defaultsVerified,
      { parallelToolCalls: "enabled", liveSearch: "disabled" },
      "documented defaults pinned against future param injection",
    );
    assert.strictEqual(
      t.maxTokens,
      undefined,
      "max_tokens is DEPRECATED on xAI and has no truncating default — never sent",
    );
    assert.strictEqual(
      t.temperature,
      undefined,
      "no official xAI tool-turn temperature guidance found — leave the default",
    );
    assert.strictEqual(t.thinking, undefined, "thinking is the Z.AI switch, never xAI's");
  });

  it("grok gate: grok-4.5/4.6/4.7 (+future 5+) pass; grok-3/2/4.20/4.1-fast/code-fast are rejected", () => {
    const inContract = ["grok-4.5", "grok-4.6", "grok-4.7", "grok-5"];
    for (const m of inContract) {
      assert.strictEqual(
        grokReasoningEffortModel(m),
        true,
        `${m} accepts reasoning_effort per the official reasoning guide`,
      );
    }
    // grok-4 / grok-4.1 retired from the API 2026-05-15; grok-3/2 predate the
    // param; code-fast/build are specialised endpoints out of contract.
    const outOfContract = [
      "grok-3",
      "grok-3-mini",
      "grok-2-1212",
      "grok-4.20-0309",
      "grok-4.1-fast",
      "grok-code-fast-1",
      "grok-build-0.1",
      "grok-voice-think-fast-2.0",
    ];
    for (const m of outOfContract) {
      assert.strictEqual(grokReasoningEffortModel(m), false, `${m} must never see reasoning_effort (400 risk)`);
    }
    assert.strictEqual(grokReasoningEffortModel(undefined), false);
    assert.strictEqual(grokReasoningEffortModel(null), false);
  });

  it("buildTuningParams: tool turns on grok-4.5+ get low; everything else stays byte-identical", () => {
    for (const m of ["grok-4.5", "grok-4.6", "grok-4.7"]) {
      assert.deepStrictEqual(
        buildTuningParams("x-ai", m, true),
        { reasoning_effort: "low" },
        `${m} tool turn caps deliberation`,
      );
    }
    assert.deepStrictEqual(buildTuningParams("x-ai", "grok-4.7", false), {}, "chat turn keeps the provider default");
    assert.deepStrictEqual(buildTuningParams("x-ai", "grok-3", true), {}, "grok-3 tool turn stays byte-identical");
    assert.deepStrictEqual(
      buildTuningParams("x-ai", "grok-code-fast-1", true),
      {},
      "code-fast endpoint out of contract",
    );
    assert.deepStrictEqual(buildTuningParams("mistral", "mistral-large", true), {}, "untuned provider byte-identical");
  });

  it("grok gate must NOT leak into DeepSeek; Z.AI pins the W6 GLM-5.2+ contract", () => {
    assert.deepStrictEqual(
      buildTuningParams("deepseek", "deepseek-chat", true),
      { max_tokens: 65536, temperature: 0, reasoning_effort: "low" },
      "deepseek accepts reasoning_effort on every model — gate is x-ai-only",
    );
    // [W6 m-579173a6] Z.AI switch UPDATED: reasoning_effort is contract on
    // GLM-5.2+ (docs.z.ai thinking guide, retrieved 2026-10-23 - "high" is
    // contract-safe across 5.2/5.3/5.3-flash). Tool turns on glm-5.3 carry
    // thinking:enabled + reasoning_effort:"high"; GLM-5.1/4.x stay
    // thinking-only (zaiReasoningEffortModel gate keeps the param absent).
    assert.deepStrictEqual(buildTuningParams("zai", "glm-5.3", true), {
      thinking: { type: "enabled" },
      reasoning_effort: "high",
    });
    assert.deepStrictEqual(buildTuningParams("zai-coding", "glm-5.3", true), {
      thinking: { type: "enabled" },
      reasoning_effort: "high",
    });
    assert.deepStrictEqual(
      buildTuningParams("zai", "glm-5.1", true),
      { thinking: { type: "enabled" } },
      "GLM-5.1: reasoning_effort out of contract - thinking-only",
    );
  });
});

// ── 2. wire level ──────────────────────────────────────────────────────────
describe("W5c wire — xAI Grok request body", () => {
  let originalFetch;
  let captured;

  beforeEach(() => {
    originalFetch = global.fetch;
    captured = null;
    global.fetch = async (_url, init) => {
      captured = JSON.parse(init.body);
      return jsonResponse({
        choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 2, reasoning_tokens: 8 },
      });
    };
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("grok-4.7 TOOL turn: reasoning_effort low on the wire + every documented-absent param stays absent", async () => {
    const engine = makeEngine();
    await engine._callOpenAICompatible(
      "sk-test",
      "grok-4.7",
      "x-ai",
      [
        { role: "system", content: STATIC_PROMPT },
        { role: "user", content: "hi" },
      ],
      TOOLS,
      30000,
    );
    assert.strictEqual(
      captured.reasoning_effort,
      "low",
      "official effort table maps low to latency-sensitive agentic tool calling",
    );
    // Absence pins — each of these is officially optimal ABSENT:
    assert.strictEqual(
      captured.parallel_tool_calls,
      undefined,
      "schema default TRUE — sending it is noise (opposite of OpenAI)",
    );
    assert.strictEqual(
      captured.search_parameters,
      undefined,
      "Live Search is opt-in and billed — YOY decides search in its own tool loop",
    );
    assert.strictEqual(captured.web_search_options, undefined, "same opt-in contract as search_parameters");
    assert.strictEqual(captured.max_tokens, undefined, "officially DEPRECATED on xAI — never sent");
    assert.strictEqual(
      captured.max_completion_tokens,
      undefined,
      "no truncating server default — leave the ceiling to the registry",
    );
    assert.strictEqual(captured.tool_choice, "auto");
  });

  it("grok-4.6 TOOL turn: same pin (whole 4.5+ generation in contract)", async () => {
    const engine = makeEngine();
    await engine._callOpenAICompatible(
      "sk-test",
      "grok-4.6",
      "x-ai",
      [
        { role: "system", content: STATIC_PROMPT },
        { role: "user", content: "hi" },
      ],
      TOOLS,
      30000,
    );
    assert.strictEqual(captured.reasoning_effort, "low");
  });

  it("grok-3 TOOL turn: NO reasoning_effort (out of contract — 400 risk), otherwise byte-identical", async () => {
    const engine = makeEngine();
    await engine._callOpenAICompatible(
      "sk-test",
      "grok-3",
      "x-ai",
      [
        { role: "system", content: STATIC_PROMPT },
        { role: "user", content: "hi" },
      ],
      TOOLS,
      30000,
    );
    assert.strictEqual(captured.reasoning_effort, undefined, "grok-3 predates the param — must stay absent");
    assert.strictEqual(captured.max_tokens, undefined);
    assert.strictEqual(captured.parallel_tool_calls, undefined);
  });

  it("grok-4.7 NO-tool turn: reasoning_effort absent — the provider decides effort for prose", async () => {
    const engine = makeEngine();
    await engine._callOpenAICompatible(
      "sk-test",
      "grok-4.7",
      "x-ai",
      [
        { role: "system", content: STATIC_PROMPT },
        { role: "user", content: "hi" },
      ],
      [],
      30000,
    );
    assert.strictEqual(captured.reasoning_effort, undefined, "chat turns keep the provider default (high)");
  });

  it("regression pin: cache contract holds — split applied + prompt_cache_key ONLY (keyed-auto, no retention)", async () => {
    const engine = makeEngine();
    const dynamicSystem = STATIC_PROMPT + "\n## MEMORY RECALL\n\n- fresh memory this turn\n- Timestamp: now";
    await engine._callOpenAICompatible(
      "sk-test",
      "grok-4.7",
      "x-ai",
      [
        { role: "system", content: dynamicSystem },
        { role: "user", content: "hi" },
      ],
      TOOLS,
      30000,
    );
    // [cache-audit 2026-12-06] official chat-completions schema declares
    // prompt_cache_key ("best-effort sticky routing ... Plumbed to
    // x-grok-conv-id") → keyed-auto: the key rides, the retention param never.
    assert.match(
      captured.prompt_cache_key,
      /^[a-f0-9]{32}$/,
      "x-ai carries the prompt_cache_key sticky-routing hint (keyed-auto)",
    );
    assert.strictEqual(
      captured.prompt_cache_retention,
      undefined,
      "prompt_cache_retention is NOT in xAI's schema — must never reach api.x.ai",
    );
    const msgs = captured.messages;
    assert.strictEqual(
      msgs[0].content,
      STATIC_PROMPT + "\n",
      "byte-stable static prefix at messages[0] (auto prefix cache)",
    );
    assert.ok(msgs[1].content.startsWith("## MEMORY RECALL"), "dynamic tail relocated before the user message");
  });
});
