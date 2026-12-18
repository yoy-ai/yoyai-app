/**
 * w5e-qwen.test.js — W5e m-579173a6 Alibaba Qwen / Model Studio
 * compatible-mode tuning, wire-proven against the OFFICIAL docs
 * (alibabacloud.com/help/en/model-studio, retrieved 2026-10-23):
 *
 *  1. REGISTRY: enableThinking.toolTurns=false (the official Function
 *     Calling guide's tool-loop example pins extra_body=
 *     {"enable_thinking": False}) + streamOptionsIncludeUsage (official
 *     streaming examples set stream_options={"include_usage":true} so the
 *     FINAL chunk carries usage). NO max_tokens/temperature pins (no
 *     compatible-mode truncating default documented) and NO
 *     reasoning_effort/thinking (those are DeepSeek's / Z.AI's switches).
 *  2. GATE: hybrid models in contract (commercial qwen-max/plus/turbo/
 *     flash default thinking ON → real override; qwen3-* OSS default OFF →
 *     no-op stabiliser); thinking-ONLY qwq- and qvq- prefixed ids, plus
 *     (no official contract page; Qwen 4 confirmed in training 2026-09-22)
 *     are rejected.
 *  3. WIRE: TOOL turns carry enable_thinking:false; streamed calls carry
 *     stream_options.include_usage; parallel_tool_calls / cache params /
 *     temperature / max_tokens stay ABSENT; tool_choice "auto" standard.
 *  4. W3 regression pin: split applied (auto mode), zero OpenAI cache
 *     params; chat turns byte-identical (no enable_thinking).
 *  5. Scope: non-qwen providers never gain stream_options (deepseek pin).
 *
 * No network, no API key: global.fetch is stubbed.
 */
/* eslint-disable no-undef */

const assert = require("node:assert");
/* eslint-disable no-undef */
// describe, it, beforeEach, afterEach come from vitest globals (vitest.config.js globals:true)
// (was require("node:test") — vitest cannot collect node:test suites)

// [DEBT dup-owner] fixture trio single owner: ./helpers/engine-fixture.js
const { makeEngine, STATIC_PROMPT, TOOLS } = require("./helpers/engine-fixture");
const { buildTuningParams, getProviderTuning, qwenEnableThinkingModel } = require("../../ai/provider-tuning");

// ── helpers (same fixtures as w5a–w5d) ─────────────────────────────────────
// [DEBT dup-owner] inline copy removed — single owner is ./helpers/json-response
// (same contract; its extra text() is read by no src/ai call site).
const { jsonResponse } = require("./helpers/json-response");


// ── 1. registry ────────────────────────────────────────────────────────────
describe("W5e registry — provider-tuning.js qwen entry", () => {
  it("qwen pins the official tool-loop + streaming knobs ONLY", () => {
    const t = getProviderTuning("qwen");
    assert.ok(t, "qwen must have a tuning entry");
    assert.deepStrictEqual(
      t.enableThinking,
      { toolTurns: false },
      'official Function Calling example: extra_body={"enable_thinking": False}',
    );
    assert.strictEqual(t.streamOptionsIncludeUsage, true, "official streaming examples: include_usage");
    assert.strictEqual(t.maxTokens, undefined, "no compatible-mode truncating default documented — never pin");
    assert.strictEqual(t.temperature, undefined, "thinking-mode sampling rules vary per family — safer absent");
    assert.strictEqual(
      t.toolTurnReasoningEffort,
      undefined,
      "reasoning_effort is DeepSeek/Mistral/xAI's param, not Qwen's",
    );
    assert.strictEqual(t.thinking, undefined, "body.thinking is Z.AI's switch, not Qwen's");
  });
});

// ── 2. gate ────────────────────────────────────────────────────────────────
describe("W5e gate — qwenEnableThinkingModel", () => {
  it("every hybrid registry model passes (ON-default commercial = real override; OFF-default OSS = stabiliser)", () => {
    const hybrid = [
      "qwen3.8-max",
      "qwen3.8-flash",
      "qwen-3.7-max",
      "qwen-3.7-flash",
      "qwen3.5-plus",
      "qwen-max",
      "qwen-plus",
      "qwen-turbo",
      "qwen3-235b-a22b",
      "qwen3-235b-a22b-2507",
      "qwen3-32b",
      "qwen3-30b-a3b",
      "qwen3-14b",
      "qwen3-8b",
      "qwen3-max",
    ];
    for (const m of hybrid) assert.strictEqual(qwenEnableThinkingModel(m), true, `${m} accepts enable_thinking`);
  });

  it("thinking-only qwq/qvq and unshipped qwen-4-* are rejected (out of contract)", () => {
    const out = [
      "qwq-32b", // thinking-ONLY (registry) — can never disable
      "qwq-32b-preview",
      "qvq-72b-preview", // vision reasoner, thinking-only family
      "qwen-4-coder", // registry id, NO official contract page (Qwen 4 in training)
      "qwen-4-max",
    ];
    for (const m of out)
      assert.strictEqual(qwenEnableThinkingModel(m), false, `${m} is out of contract for enable_thinking`);
    assert.strictEqual(qwenEnableThinkingModel(undefined), false);
  });
});

// ── 3. buildTuningParams ───────────────────────────────────────────────────
describe("W5e buildTuningParams — qwen knobs", () => {
  it("TOOL turn: enable_thinking:false; streamed adds stream_options.include_usage", () => {
    assert.deepStrictEqual(buildTuningParams("qwen", "qwen3.8-max", true), { enable_thinking: false });
    assert.deepStrictEqual(buildTuningParams("qwen", "qwen3.8-max", true, true), {
      enable_thinking: false,
      stream_options: { include_usage: true },
    });
  });

  it("CHAT turn: no enable_thinking (provider default); stream_options still applies when streaming", () => {
    assert.deepStrictEqual(buildTuningParams("qwen", "qwen3.8-max", false), {});
    assert.deepStrictEqual(buildTuningParams("qwen", "qwen3.8-max", false, true), {
      stream_options: { include_usage: true },
    });
  });

  it("gated models: qwq-32b / qwen-4-coder tool turns stay byte-identical (no enable_thinking)", () => {
    assert.deepStrictEqual(buildTuningParams("qwen", "qwq-32b", true), {});
    assert.deepStrictEqual(buildTuningParams("qwen", "qwen-4-coder", true), {});
  });

  it("scope pin: non-qwen providers never gain stream_options", () => {
    const deepseek = buildTuningParams("deepseek", "deepseek-v4-pro", true, true);
    assert.strictEqual(deepseek.stream_options, undefined, "stream_options is qwen-entry-scoped");
    assert.strictEqual(deepseek.enable_thinking, undefined);
  });
});

// ── 4. wire level ──────────────────────────────────────────────────────────
describe("W5e wire — Qwen compatible-mode request body", () => {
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

  it("TOOL turn (qwen3.8-max, non-stream): enable_thinking:false; every other knob ABSENT", async () => {
    const engine = makeEngine();
    await engine._callOpenAICompatible(
      "sk-test",
      "qwen3.8-max",
      "qwen",
      [
        { role: "system", content: STATIC_PROMPT },
        { role: "user", content: "hi" },
      ],
      TOOLS,
      30000,
    );
    assert.strictEqual(captured.enable_thinking, false, "official tool-loop example pin");
    assert.strictEqual(captured.stream_options, undefined, "non-streamed call — no stream_options");
    assert.strictEqual(
      captured.parallel_tool_calls,
      undefined,
      "qwen follows the OpenAI-compat default; YOY pins nothing",
    );
    assert.strictEqual(captured.prompt_cache_key, undefined, "W3 auto mode — DashScope implicit context cache");
    assert.strictEqual(captured.prompt_cache_retention, undefined);
    assert.strictEqual(captured.temperature, undefined, "never pin (thinking-mode sampling rules vary)");
    assert.strictEqual(captured.max_tokens, undefined, "never pin (no truncating default documented)");
    assert.strictEqual(captured.reasoning_effort, undefined, "not Qwen's param");
    assert.strictEqual(captured.thinking, undefined, "not Qwen's switch");
    assert.strictEqual(captured.tool_choice, "auto");
  });

  it("TOOL turn (qwq-32b): NO enable_thinking (thinking-only — out of contract)", async () => {
    const engine = makeEngine();
    await engine._callOpenAICompatible(
      "sk-test",
      "qwq-32b",
      "qwen",
      [
        { role: "system", content: STATIC_PROMPT },
        { role: "user", content: "hi" },
      ],
      TOOLS,
      30000,
    );
    assert.strictEqual(
      captured.enable_thinking,
      undefined,
      "qwq cannot disable thinking — param must stay off the wire",
    );
  });

  it("TOOL turn (qwen-4-coder): NO enable_thinking (unshipped generation, no contract page)", async () => {
    const engine = makeEngine();
    await engine._callOpenAICompatible(
      "sk-test",
      "qwen-4-coder",
      "qwen",
      [
        { role: "system", content: STATIC_PROMPT },
        { role: "user", content: "hi" },
      ],
      TOOLS,
      30000,
    );
    assert.strictEqual(captured.enable_thinking, undefined, "no official qwen-4 contract — gated out until docs land");
  });

  it("CHAT turn (qwen-plus): no enable_thinking (provider default, byte-identical) + W3 auto-cache split pin", async () => {
    const engine = makeEngine();
    const dynamicSystem = STATIC_PROMPT + "\n## MEMORY RECALL\n\n- fresh memory this turn\n- Timestamp: now";
    await engine._callOpenAICompatible(
      "sk-test",
      "qwen-plus",
      "qwen",
      [
        { role: "system", content: dynamicSystem },
        { role: "user", content: "hi" },
      ],
      [],
      30000,
    );
    assert.strictEqual(captured.enable_thinking, undefined, "chat turns let the provider decide — no pin");
    assert.strictEqual(
      captured.prompt_cache_key,
      undefined,
      "DashScope context cache is implicit/free — no explicit params",
    );
    const msgs = captured.messages;
    assert.strictEqual(
      msgs[0].content,
      STATIC_PROMPT + "\n",
      "byte-stable static prefix at messages[0] (auto prefix cache)",
    );
    assert.ok(msgs[1].content.startsWith("## MEMORY RECALL"), "dynamic tail relocated before the user message");
  });

  it("STREAMED call: stream_options.include_usage:true on the wire (final-chunk usage — the official streaming shape)", async () => {
    const engine = makeEngine(() => {});
    await engine._callOpenAICompatible(
      "sk-test",
      "qwen3.8-max",
      "qwen",
      [
        { role: "system", content: STATIC_PROMPT },
        { role: "user", content: "hi" },
      ],
      TOOLS,
      30000,
    );
    assert.deepStrictEqual(captured.stream_options, { include_usage: true }, "official streaming example param");
    assert.strictEqual(captured.enable_thinking, false, "tool-turn pin holds on streamed calls");
  });
});
