/**
 * w6 — m-579173a6 W6 audit fixes: Z.AI reasoning_effort pin + Mistral
 * think-replay (Boss cache/token-efficiency directive: default "max" effort
 * burns the top reasoning tier on every agent round-trip; Mistral drops its
 * reasoning trace across tool-loop turns, which the official docs say
 * degrades output quality).
 *
 * Evidence (retrieved 2026-10-23):
 * - docs.z.ai/guides/capabilities/thinking: reasoning_effort "only supported
 *   by GLM-5.2 and above"; values max (default+recommended) / high / low
 *   (5.3-only); GLM-5.2 maps low|medium→high, xhigh→max.
 * - docs.mistral.ai/capabilities/reasoning/: "always replay the full
 *   assistant message (including ThinkChunk) back into the message history.
 *   Dropping the reasoning trace across turns degrades model performance."
 *
 * No network, no API key: global.fetch is stubbed.
 */

const assert = require("node:assert");
/* eslint-disable no-undef */
// describe, it, beforeEach, afterEach come from vitest globals (vitest.config.js globals:true)
// (was require("node:test") — vitest cannot collect node:test suites)

const { makeEngine } = require("./helpers/engine-fixture");
const {
  buildTuningParams,
  getProviderTuning,
  zaiReasoningEffortModel,
  assistantReplayContent,
  requiresThinkReplay,
} = require("../../ai/provider-tuning");
const { normalizeContentChunks } = require("../../ai/content-chunks");
const { streamOpenAI } = require("../../ai/streaming");

// jsonResponse: owner lives in ./helpers/json-response.js (dup-owner debt w6; was the 14th
// hand-spelled copy and had DRIFTED — missing text(), exactly the divergence the owner was
// created to end). src/ai never calls resp.text() so the added field is behaviour-neutral.
const { jsonResponse } = require("./helpers/json-response");

// ── helpers (same fixtures as w5a–w5l) ─────────────────────────────────────

function sseResponse(chunks) {
  let i = 0;
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: {
      getReader() {
        return {
          async read() {
            if (i >= chunks.length) return { done: true, value: undefined };
            return { done: false, value: new TextEncoder().encode(chunks[i++]) };
          },
          releaseLock() {},
        };
      },
    },
  };
}

const TOOLS = [
  {
    type: "function",
    function: {
      name: "shell_exec",
      description: "run a shell command",
      parameters: { type: "object", properties: {}, required: [] },
    },
  },
];

const MISTRAL_CHUNK_CONTENT = [
  { type: "thinking", thinking: [{ type: "text", text: "user wants ls — run it" }] },
  { type: "text", text: "Running ls." },
];

// ── 1. registry — zai reasoning_effort pin ─────────────────────────────────
describe("W6 registry — zai/zai-coding reasoning_effort pin", () => {
  it("gate: contract is GLM-5.2+ only", () => {
    assert.strictEqual(zaiReasoningEffortModel("glm-5.2"), true);
    assert.strictEqual(zaiReasoningEffortModel("glm-5.3"), true);
    assert.strictEqual(zaiReasoningEffortModel("glm-5.3-flash"), true);
    assert.strictEqual(zaiReasoningEffortModel("glm-5.3-flashx"), true);
    assert.strictEqual(zaiReasoningEffortModel("glm-5.1"), false, "5.1 out of contract");
    assert.strictEqual(zaiReasoningEffortModel("glm-4.7"), false);
    assert.strictEqual(zaiReasoningEffortModel("glm-4.5-air"), false);
    assert.strictEqual(zaiReasoningEffortModel(undefined), false);
  });

  it("tool turn on glm-5.2/5.3: thinking enabled + effort high (trims default max)", () => {
    for (const m of ["glm-5.2", "glm-5.3", "glm-5.3-flash"]) {
      assert.deepStrictEqual(
        buildTuningParams("zai", m, true, false),
        {
          thinking: { type: "enabled" },
          reasoning_effort: "high",
        },
        `${m}: effort pin rides the tool turn`,
      );
    }
  });

  it("tool turn on glm-5.1/4.x: gate holds — effort never sent", () => {
    assert.deepStrictEqual(
      buildTuningParams("zai", "glm-5.1", true, false),
      {
        thinking: { type: "enabled" },
      },
      "5.1: thinking switch only, no effort field",
    );
    assert.deepStrictEqual(buildTuningParams("zai", "glm-4.7", true, false), {
      thinking: { type: "enabled" },
    });
  });

  it("chat turns stay byte-identical (no pins at all)", () => {
    assert.deepStrictEqual(buildTuningParams("zai", "glm-5.2", false, false), {});
    assert.deepStrictEqual(buildTuningParams("zai-coding", "glm-5.3", false, true), {});
  });

  it("zai-coding 5.3 family carries the same pin", () => {
    assert.deepStrictEqual(buildTuningParams("zai-coding", "glm-5.3", true, true), {
      thinking: { type: "enabled" },
      reasoning_effort: "high",
    });
  });

  it("tuning entries expose the new fields", () => {
    assert.strictEqual(getProviderTuning("zai").reasoningEffort.toolTurns, "high");
    assert.strictEqual(getProviderTuning("zai-coding").reasoningEffort.toolTurns, "high");
  });
});

// ── 2. think-replay helpers ────────────────────────────────────────────────
describe("W6 helpers — assistantReplayContent / requiresThinkReplay", () => {
  it("mistral: raw ContentChunk[] preserved verbatim (identity)", () => {
    assert.strictEqual(requiresThinkReplay("mistral"), true);
    const raw = [...MISTRAL_CHUNK_CONTENT];
    assert.strictEqual(assistantReplayContent("mistral", raw, "Running ls."), raw);
  });

  it("non-mistral: normalized text-only (historical byte-identical contract)", () => {
    for (const p of ["deepseek", "groq", "cerebras", "together", "moonshot", "zai", "openai"]) {
      assert.strictEqual(requiresThinkReplay(p), false, `${p} keeps CoT-free history`);
      const out = assistantReplayContent(p, MISTRAL_CHUNK_CONTENT, "Running ls.");
      assert.strictEqual(out, "Running ls.", `${p}: string replay`);
    }
  });

  it("normalizer sanity: think inner text → reasoning, text chunk → content", () => {
    const n = normalizeContentChunks(MISTRAL_CHUNK_CONTENT);
    assert.strictEqual(n.content, "Running ls.");
    assert.strictEqual(n.reasoning, "user wants ls — run it");
  });
});

// ── 3. wire — engine request bodies (fetch stub) ───────────────────────────
describe("W6 wire — engine request bodies", () => {
  let originalFetch;
  let requests;

  beforeEach(() => {
    originalFetch = global.fetch;
    requests = [];
    global.fetch = async (_url, init) => {
      requests.push(JSON.parse(init.body));
      // round 1: tool call (drives the tool loop); later rounds: a reply that DECLARES
      // completion, so the loop terminates instead of hitting the 50-round guard.
      // [un-dark 2026-12-18] Since #4924 (src/ai/engine-continue-decision.js) a reply shorter than
      // 160 chars that follows a tool round and does not say "TASK COMPLETE" is treated as
      // mid-task narration: the engine injects a continuation nudge and goes round again. A bare
      // "done" therefore never ended this loop (51 rounds, then "Too many tool call rounds").
      // This suite was dark when #4924 landed (mis-excluded by the runner-marker scan), so
      // nobody saw it. The wire assertions below are unchanged.
      if (requests.length === 1) {
        return jsonResponse({
          choices: [
            {
              message: {
                role: "assistant",
                content: MISTRAL_CHUNK_CONTENT,
                tool_calls: [
                  {
                    id: "call_w6",
                    type: "function",
                    function: { name: "shell_exec", arguments: "{}" },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        });
      }
      return jsonResponse({
        choices: [
          {
            message: { role: "assistant", content: "TASK COMPLETE — done" },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      });
    };
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("zai glm-5.2 tool turn: effort high + thinking enabled on the wire", async () => {
    const engine = makeEngine();
    const result = await engine._callProvider(
      { provider: "zai", key: "z-test", model: "glm-5.2" },
      [
        { role: "system", content: "You are YOY." },
        { role: "user", content: "run ls" },
      ],
      TOOLS,
      [],
      15000,
    );
    assert.ok(result.ok !== false, "call completes");
    const body = requests[0];
    assert.strictEqual(body.reasoning_effort, "high", "default max trimmed for decisive tool calls");
    assert.deepStrictEqual(body.thinking, { type: "enabled" }, "hybrid switch rides the same turn");
  });

  it("zai glm-5.1 tool turn: effort stays OFF the wire (gate holds)", async () => {
    const engine = makeEngine();
    await engine._callProvider(
      { provider: "zai", key: "z-test", model: "glm-5.1" },
      [
        { role: "system", content: "You are YOY." },
        { role: "user", content: "run ls" },
      ],
      TOOLS,
      [],
      15000,
    );
    const body = requests[0];
    assert.strictEqual(body.reasoning_effort, undefined, "5.1 out of contract");
    assert.deepStrictEqual(body.thinking, { type: "enabled" });
  });

  it("mistral tool turn: assistant replay history keeps ThinkChunk[] verbatim", async () => {
    const engine = makeEngine();
    await engine._callProvider(
      { provider: "mistral", key: "m-test", model: "mistral-medium-3-5" },
      [
        { role: "system", content: "You are YOY." },
        { role: "user", content: "run ls" },
      ],
      TOOLS,
      [],
      15000,
    );
    assert.ok(requests.length >= 2, "tool loop made a second request");
    const assistantMsgs = requests[1].messages.filter((m) => m.role === "assistant" && m.tool_calls);
    assert.ok(assistantMsgs.length >= 1, "assistant message in history");
    const content = assistantMsgs[0].content;
    assert.ok(Array.isArray(content), "mistral replay content stays ContentChunk[] (official multi-turn guidance)");
    assert.deepStrictEqual(content, MISTRAL_CHUNK_CONTENT, "verbatim — think trace preserved for the model");
    assert.strictEqual(assistantMsgs[0].reasoning_content, undefined, "not the kimi/minimax preserved-thinking shape");
  });

  it("non-mistral (deepseek) same-shaped response: replay collapses to text-only", async () => {
    const engine = makeEngine();
    await engine._callProvider(
      { provider: "deepseek", key: "ds-test", model: "deepseek-chat" },
      [
        { role: "system", content: "You are YOY." },
        { role: "user", content: "run ls" },
      ],
      TOOLS,
      [],
      15000,
    );
    assert.ok(requests.length >= 2, "tool loop made a second request");
    const assistantMsgs = requests[1].messages.filter((m) => m.role === "assistant" && m.tool_calls);
    assert.ok(assistantMsgs.length >= 1);
    assert.strictEqual(
      typeof assistantMsgs[0].content,
      "string",
      "deepseek history stays CoT-free (never-feed-back contract)",
    );
  });
});

// ── 4. streaming — mistralThinkChunks capture ──────────────────────────────
describe("W6 streaming — think-chunk capture for mistral replay", () => {
  it("delta.content ContentChunk[]: thinking chunks captured verbatim, text through stripper", async () => {
    const chunks = [
      'data: {"choices":[{"delta":{"content":[{"type":"thinking","thinking":[{"type":"text","text":"hmm — checking"}]},{"type":"text","text":"Run"}]}}]}\n\n',
      'data: {"choices":[{"delta":{"content":[{"type":"text","text":"ning ls."}]}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
      "data: [DONE]\n\n",
    ];
    const result = await streamOpenAI(sseResponse(chunks), () => {}, null, null);
    assert.deepStrictEqual(
      result.mistralThinkChunks,
      [{ type: "thinking", thinking: [{ type: "text", text: "hmm — checking" }] }],
      "raw think chunk captured for the replay layer",
    );
    assert.strictEqual(result.fullText, "Running ls.");
    assert.strictEqual(result.reasoningText, "hmm — checking");
    assert.strictEqual(result.streamComplete, true);

    // stream-side replay contract: chunks + final text rebuild the full message
    const replay = assistantReplayContent(
      "mistral",
      [...result.mistralThinkChunks, { type: "text", text: result.fullText }],
      result.fullText,
    );
    assert.ok(Array.isArray(replay) && replay.length === 2, "rebuild = [think, text]");
  });

  it("plain string deltas: capture list stays empty (non-mistral byte-identical)", async () => {
    const chunks = [
      'data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
      "data: [DONE]\n\n",
    ];
    const result = await streamOpenAI(sseResponse(chunks), () => {}, null, null);
    assert.deepStrictEqual(result.mistralThinkChunks, []);
    assert.strictEqual(result.fullText, "Hello");
  });
});
