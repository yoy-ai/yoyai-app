/**
 * w5a-deepseek.test.js — W5a m-579173a6 DeepSeek native tuning, wire-proven.
 *
 * DeepSeek runs the generic OpenAI-compatible path; this unit adds the
 * documented DeepSeek-specific knobs and fixes the reasoner stream handling,
 * each backed by official docs. FACTS REFRESHED 2026-10-23 (second pass —
 * the official create-chat-completion page rendered successfully and
 * supersedes the 2024-era audit figures pinned by the first W5a commit):
 *
 *  1. REGISTRY: buildTuningParams() emits the documented DeepSeek body knobs:
 *     max_tokens = registry-declared maxOutput (deepseek-v4.1-flash 393216 =
 *     exactly the documented 384K ceiling; "value must be between 1 and 384K
 *     ... when not set, the default is 8K in non-thinking mode, 64K in
 *     thinking mode" — the old 8192 pin LOWERED the thinking-mode default),
 *     temperature 0.0 on ALL turns (official parameter_settings table:
 *     Coding/Math 0.0 — YOY's agent turns are coding/analysis), and
 *     reasoning_effort "low" on tool turns only (top-level param, values
 *     none|low|high|max, default high; "medium" maps to high server-side so
 *     "low" is the real decisive step; no-tool turns keep full reasoning).
 *  2. WIRE: a DeepSeek tool call carries max_tokens 393216 + temperature 0 +
 *     reasoning_effort "low"; a free chat turn drops reasoning_effort but
 *     keeps max_tokens + temperature.
 *  3. WIRE (zero-regression): an untuned compat provider (groq, "auto"-cache
 *     but no tuning entry) stays byte-identical — no max_tokens, no
 *     temperature, no reasoning_effort.
 *  4. STREAM: DeepSeek reasoner CoT arrives as delta.reasoning_content;
 *     streaming.js must surface it as result.reasoningText while fullText
 *     stays CoT-free (the DeepSeek API rejects reasoning_content fed back as
 *     history, and fullText is persisted into history).
 *  5. WIRE (regression pin): the W3 cache contract holds for DeepSeek —
 *     split applied (auto mode), zero OpenAI-only cache params.
 *
 * No network, no API key: global.fetch is stubbed.
 */
/* eslint-disable no-undef */

const assert = require("node:assert");
/* eslint-disable no-undef */
// describe, it, beforeEach, afterEach come from vitest globals (vitest.config.js globals:true)
// (was require("node:test") — vitest cannot collect node:test suites)

const { buildTuningParams, PROVIDER_TUNING, getProviderTuning } = require("../../ai/provider-tuning");
const { streamOpenAI } = require("../../ai/streaming");

// ── helpers (same fixtures as w3-cache-unblock.test.js) ────────────────────
// [DEBT dup-owner] jsonResponse had 12 byte-identical copies across src/tests;
// the owner now lives in ./helpers/json-response.js.
const { jsonResponse } = require("./helpers/json-response");

// [DEBT dup-owner] fixture trio single owner: ./helpers/engine-fixture.js
const { makeEngine, sseResponse, STATIC_PROMPT, TOOLS } = require("./helpers/engine-fixture");


const API_CEILING = 384 * 1024; // 393216, documented hard ceiling
// Registry: deepseek-v4.1-flash maxOutput 393216 == the ceiling exactly.
const WIRE_MODEL = "deepseek-v4.1-flash";
const EXPECTED_MAX_TOKENS = 393216;

// ── 1. tuning registry ─────────────────────────────────────────────────────
describe("W5a registry — provider-tuning.js (refreshed facts)", () => {
  it("deepseek + deepseek-cn: registry max_tokens mode, temp 0, tool-turn effort low", () => {
    for (const p of ["deepseek", "deepseek-cn"]) {
      const t = getProviderTuning(p);
      assert.ok(t, `${p} must have a tuning entry`);
      assert.strictEqual(t.maxTokens, "registry", `${p}: registry-declared maxOutput, not a stale hardcode`);
      assert.strictEqual(t.maxTokensCeiling, API_CEILING, `${p}: documented 384K clamp`);
      assert.strictEqual(t.temperature, 0, `${p}: official Coding/Math recommendation 0.0`);
      assert.strictEqual(
        t.toolTurnReasoningEffort,
        "low",
        `${p}: medium maps to high server-side — low is the real cap`,
      );
    }
  });

  it("buildTuningParams: tool turns get max_tokens + temperature + effort; no-tool keeps full reasoning", () => {
    const withTools = buildTuningParams("deepseek", WIRE_MODEL, true);
    assert.strictEqual(
      withTools.max_tokens,
      EXPECTED_MAX_TOKENS,
      "registry maxOutput (393216), clamped to the 384K ceiling",
    );
    assert.strictEqual(withTools.temperature, 0, "official Coding/Math 0.0 on tool turns");
    assert.strictEqual(withTools.reasoning_effort, "low", "decisive tool-loop step");

    const noTools = buildTuningParams("deepseek", WIRE_MODEL, false);
    assert.strictEqual(
      noTools.max_tokens,
      EXPECTED_MAX_TOKENS,
      "ceiling still pinned — truncation guard risk exists on prose turns too",
    );
    assert.strictEqual(noTools.temperature, 0);
    assert.strictEqual(
      noTools.reasoning_effort,
      undefined,
      "no-tool turns keep the default high effort for deep one-shot analysis",
    );
  });

  it("untuned providers get {} — byte-identical wire (u4/W3 zero-regression guarantee)", () => {
    // [W5e] qwen moved out of this list — it gained a tuning entry
    // (enable_thinking + stream_options) with its own w5e test coverage.
    // together stays untuned until its w5h unit.
    for (const p of ["openai", "groq", "zai", "together", "totally-unknown", undefined, null]) {
      assert.deepStrictEqual(buildTuningParams(p, "any-model", true), {}, `${p} must stay byte-identical`);
    }
    assert.strictEqual(getProviderTuning("openai"), null);
  });

  it("registry unavailable → fallback 65536, never above the 384K ceiling", () => {
    const p = buildTuningParams("deepseek", "totally-unknown-model-id", true);
    assert.ok(
      p.max_tokens > 0 && p.max_tokens <= API_CEILING,
      `fallback stays within the ceiling (got ${p.max_tokens})`,
    );
  });
});

// ── 2. wire level ──────────────────────────────────────────────────────────
describe("W5a wire — DeepSeek request body (refreshed facts)", () => {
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

  it("deepseek TOOL turn: max_tokens 393216 + temperature 0 + reasoning_effort low on the wire", async () => {
    const engine = makeEngine();
    await engine._callOpenAICompatible(
      "sk-test",
      WIRE_MODEL,
      "deepseek",
      [
        { role: "system", content: STATIC_PROMPT },
        { role: "user", content: "hi" },
      ],
      TOOLS,
      30000,
    );
    assert.strictEqual(
      captured.max_tokens,
      EXPECTED_MAX_TOKENS,
      "registry maxOutput replaces the silent 8K non-thinking default",
    );
    assert.strictEqual(captured.temperature, 0, "official Coding/Math 0.0");
    assert.strictEqual(captured.reasoning_effort, "low", "tool-turn effort cap (default high stalls agent loops)");
    assert.strictEqual(captured.tool_choice, "auto");
  });

  it("deepseek NO-tool turn: max_tokens + temperature pinned, reasoning_effort absent", async () => {
    const engine = makeEngine();
    await engine._callOpenAICompatible(
      "sk-test",
      WIRE_MODEL,
      "deepseek",
      [
        { role: "system", content: STATIC_PROMPT },
        { role: "user", content: "hi" },
      ],
      [],
      30000,
    );
    assert.strictEqual(captured.max_tokens, EXPECTED_MAX_TOKENS);
    assert.strictEqual(captured.temperature, 0);
    assert.strictEqual(captured.reasoning_effort, undefined, "one-shot analysis keeps full default reasoning");
  });

  it("regression pin: W3 cache contract holds — split applied, ZERO OpenAI cache params", async () => {
    const engine = makeEngine();
    const dynamicSystem = STATIC_PROMPT + "\n## MEMORY RECALL\n\n- fresh memory this turn\n- Timestamp: now";
    await engine._callOpenAICompatible(
      "sk-test",
      WIRE_MODEL,
      "deepseek",
      [
        { role: "system", content: dynamicSystem },
        { role: "user", content: "hi" },
      ],
      TOOLS,
      30000,
    );
    assert.strictEqual(captured.prompt_cache_key, undefined, "OpenAI-only param must never reach api.deepseek.com");
    assert.strictEqual(
      captured.prompt_cache_retention,
      undefined,
      "OpenAI-only param must never reach api.deepseek.com",
    );
    const msgs = captured.messages;
    assert.strictEqual(msgs[0].content, STATIC_PROMPT + "\n", "byte-stable static prefix at messages[0] (auto cache)");
    assert.ok(msgs[1].content.startsWith("## MEMORY RECALL"), "dynamic tail relocated before the user message");
  });
});

// ── 3. reasoner stream ─────────────────────────────────────────────────────
describe("W5a stream — DeepSeek reasoner reasoning_content", () => {
  it("reasoning_content captured as result.reasoningText; fullText stays CoT-free", async () => {
    const chunks = [
      'data: {"choices":[{"delta":{"reasoning_content":"Let me think. "}}]}\n\n',
      'data: {"choices":[{"delta":{"reasoning_content":"The file is at src/ai."}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"The file lives in src/ai."},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
      "data: [DONE]\n\n",
    ];
    const result = await streamOpenAI(sseResponse(chunks), () => {}, null, null);
    assert.strictEqual(result.reasoningText, "Let me think. The file is at src/ai.");
    assert.strictEqual(
      result.fullText,
      "The file lives in src/ai.",
      "CoT must never leak into fullText (history persistence)",
    );
    assert.strictEqual(result.streamComplete, true);
  });

  it("non-reasoning stream unchanged: no reasoningText, content accumulates", async () => {
    const chunks = [
      'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":" world"},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
      "data: [DONE]\n\n",
    ];
    const result = await streamOpenAI(sseResponse(chunks), () => {}, null, null);
    assert.strictEqual(result.reasoningText, "");
    assert.strictEqual(result.fullText, "Hello world");
    assert.strictEqual(result.streamComplete, true);
  });
});
