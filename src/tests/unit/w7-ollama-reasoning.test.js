/**
 * w7-ollama-reasoning.test.js — W7 2026-11-19 Ollama ≥0.40 thinking streams.
 *
 * Ollama 0.40's OpenAI-compatible /v1 chat endpoint streams chain-of-thought
 * for thinking models (e.g. qwen3.5 ARA heretic variants) as `delta.reasoning`
 * — a THIRD reasoning wire shape after DeepSeek's `delta.reasoning_content`
 * (W5a) and Mistral's ContentChunk[] ThinkChunks (W5d). This suite pins the
 * parser contract for the new field:
 *
 *  1. STREAM: delta.reasoning fragments accumulate into result.reasoningText;
 *     fullText stays CoT-free (history-persistence contract — same as W5a).
 *  2. UI: onChunk NEVER carries reasoning (CoT is not chat text; DeepSeek
 *     parity — reasoning surfaces via the assembled message, not the delta
 *     tap).
 *  3. LIVENESS MOTIVATION (why capture matters): before the fix the deltas
 *     vanished at the parser, so a minutes-long thinking phase produced zero
 *     observable output — indistinguishable from a wedged provider to the
 *     240s idle-tier no-progress watchdog (progress-watchdog.js) and the
 *     relay streaming guards.
 *  4. MIXED: a delta may carry reasoning + content together (Ollama emits
 *     reasoning before content on the same choice object shape).
 *  5. GUARD: empty-string and non-string reasoning values are ignored
 *     (mirrors the reasoning_content guard exactly).
 *
 * Verified live 2026-11-19 13:50 against ollama 0.40.16 +
 * richardyoung/qwen3.5-4b-ara-heretic-32k (May's local model): thinking turns
 * stream; without this capture the engine's custom-endpoint path (May's local
 * route) assembled an empty reasoning_content for them.
 */
const assert = require("node:assert");
/* eslint-disable no-undef */
// describe, it come from vitest globals (vitest.config.js globals:true)
const { streamOpenAI } = require("../../ai/streaming");
const { sseResponse } = require("./helpers/engine-fixture");

describe("W7 stream — Ollama ≥0.40 delta.reasoning", () => {
  it("thinking stream: delta.reasoning accumulates into reasoningText; fullText stays CoT-free", async () => {
    const chunks = [
      'data: {"choices":[{"delta":{"reasoning":"The user greets in character. "}}]}\n\n',
      'data: {"choices":[{"delta":{"reasoning":"Respond as Mark Gor."}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"Ho jeh, brother."},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
      "data: [DONE]\n\n",
    ];
    const result = await streamOpenAI(sseResponse(chunks), () => {}, null, null);
    assert.strictEqual(result.reasoningText, "The user greets in character. Respond as Mark Gor.");
    assert.strictEqual(result.fullText, "Ho jeh, brother.", "CoT must never leak into fullText (history persistence)");
    assert.strictEqual(result.streamComplete, true);
  });

  it("onChunk never carries reasoning — content only (DeepSeek reasoning_content parity)", async () => {
    const surfaced = [];
    const chunks = [
      'data: {"choices":[{"delta":{"reasoning":"internal thought"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"visible reply"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
      "data: [DONE]\n\n",
    ];
    await streamOpenAI(sseResponse(chunks), (c) => surfaced.push(c), null, null);
    assert.deepStrictEqual(surfaced, ["visible reply"], "reasoning must not surface as chat text");
  });

  it("one delta carrying reasoning AND content: both captured, kept separate", async () => {
    const chunks = [
      'data: {"choices":[{"delta":{"reasoning":"plan it","content":"do it"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
      "data: [DONE]\n\n",
    ];
    const result = await streamOpenAI(sseResponse(chunks), () => {}, null, null);
    assert.strictEqual(result.reasoningText, "plan it");
    assert.strictEqual(result.fullText, "do it");
  });

  it("reasoning followed by a tool call: thinking + tool-call turns keep both halves", async () => {
    const chunks = [
      'data: {"choices":[{"delta":{"reasoning":"I need the shell tool."}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"shell","arguments":"{\\"cmd\\":"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"ls\\"}"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
      "data: [DONE]\n\n",
    ];
    const result = await streamOpenAI(sseResponse(chunks), () => {}, null, null);
    assert.strictEqual(result.reasoningText, "I need the shell tool.");
    assert.strictEqual(result.fullText, "");
    assert.strictEqual(result.toolCalls.length, 1);
    assert.strictEqual(result.toolCalls[0].function.name, "shell");
    assert.strictEqual(result.toolCalls[0].function.arguments, '{"cmd":"ls"}');
    assert.strictEqual(result.finishReason, "tool_calls");
  });

  it("guard: empty-string and non-string reasoning values are ignored (reasoning_content guard parity)", async () => {
    const chunks = [
      'data: {"choices":[{"delta":{"reasoning":""}}]}\n\n',
      'data: {"choices":[{"delta":{"reasoning":null}}]}\n\n',
      'data: {"choices":[{"delta":{"reasoning":123,"content":"ok"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
      "data: [DONE]\n\n",
    ];
    const result = await streamOpenAI(sseResponse(chunks), () => {}, null, null);
    assert.strictEqual(result.reasoningText, "", "no partial/garbage accumulation");
    assert.strictEqual(result.fullText, "ok");
  });

  it("both wire shapes in one stream (defensive): reasoning + reasoning_content both accumulate", async () => {
    const chunks = [
      'data: {"choices":[{"delta":{"reasoning":"ollama-think "}}]}\n\n',
      'data: {"choices":[{"delta":{"reasoning_content":"deepseek-think"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
      "data: [DONE]\n\n",
    ];
    const result = await streamOpenAI(sseResponse(chunks), () => {}, null, null);
    assert.strictEqual(result.reasoningText, "ollama-think deepseek-think");
  });
});
