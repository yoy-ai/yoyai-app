/**
 * w5d-mistral.test.js — W5d m-579173a6 Mistral La Plateforme tuning,
 * wire-proven against the OFFICIAL openapi.yaml (docs.mistral.ai, retrieved
 * 2026-10-23) + the official reasoning guide.
 *
 *  1. REGISTRY: parallel_tool_calls defaults TRUE (schema default — absent =
 *     optimal, same as xAI; shouldUseParallelToolCalls stays openai-only),
 *     request body is additionalProperties:false (every absence is a pin),
 *     prompt_cache_key exists but W3 keeps mistral in "auto" mode.
 *  2. GATE: reasoning_effort is contract only on mistral-small-latest /
 *     mistral-medium-3-5 / mistral-large-4-0+ (official reasoning guide;
 *     "high" recommended for agentic/code). large-3/small-2503/small-4/
 *     nemo/ministral/codestral/devstral/pixtral/open-* and the DEPRECATED
 *     magistral-* reasoners are out of contract.
 *  3. WIRE: tool turns on in-contract models carry reasoning_effort:"high";
 *     parallel_tool_calls / prompt_cache_key / prompt_cache_retention /
 *     temperature / max_tokens all stay ABSENT.
 *  4. RESPONSE: with effort="high", message.content becomes a ContentChunk[]
 *     (ThinkChunk{type:"thinking",thinking:[TextChunk]} + TextChunk{type:
 *     "text"}) instead of a string — AssistantMessage.content anyOf
 *     [string, null, array<ContentChunk>] in the official schema. YOY
 *     normalizes via content-chunks.js: text → content/history, thinking →
 *     reasoningText (never fed back — same contract as DeepSeek/GLM CoT).
 *  5. STREAM: DeltaMessage.content carries the same anyOf — streamed chunk
 *     arrays split into fullText/reasoningText; plain-string deltas stay
 *     byte-identical (regression).
 *  6. W3 regression pin: split applied (auto mode), zero OpenAI cache params.
 *
 * No network, no API key: global.fetch is stubbed.
 */
/* eslint-disable no-undef */

const assert = require("node:assert");
/* eslint-disable no-undef */
// describe, it, beforeEach, afterEach come from vitest globals (vitest.config.js globals:true)
// (was require("node:test") — vitest cannot collect node:test suites)

const { buildTuningParams, getProviderTuning, mistralReasoningEffortModel } = require("../../ai/provider-tuning");
const { normalizeContentChunks } = require("../../ai/content-chunks");
const { shouldUseParallelToolCalls } = require("../../ai/engine-helpers");
const { streamOpenAI } = require("../../ai/streaming");

// ── helpers (same fixtures as w5a/w5b/w5c) ──────────────────────────────────
// [DEBT dup-owner] jsonResponse had 12 byte-identical copies across src/tests;
// the owner now lives in ./helpers/json-response.js.
const { jsonResponse } = require("./helpers/json-response");
// [DEBT dup-owner] fixture trio single owner: ./helpers/engine-fixture.js
const { makeEngine, sseResponse, STATIC_PROMPT, TOOLS } = require("./helpers/engine-fixture");

// ── 1. registry + gates ────────────────────────────────────────────────────
describe("W5d registry — provider-tuning.js mistral entry", () => {
  it("mistral pins the documented defaults and adds ONLY reasoning_effort", () => {
    const t = getProviderTuning("mistral");
    assert.ok(t, "mistral must have a tuning entry");
    assert.deepStrictEqual(
      t.defaultsVerified,
      { parallelToolCalls: "enabled", promptCacheKey: "w3-auto-mode" },
      "openapi.yaml: parallel default true; prompt_cache_key exists but W3 profile keeps it off",
    );
    assert.strictEqual(
      t.toolTurnReasoningEffort,
      "high",
      "official reasoning guide: high recommended for agentic/code",
    );
    assert.strictEqual(t.maxTokens, undefined, "no truncating default documented — never pin");
    assert.strictEqual(t.temperature, undefined, "no official Mistral temperature guidance — never pin");
    assert.strictEqual(t.thinking, undefined, "body.thinking is Z.AI's switch, not Mistral's");
  });

  it("gate: small-latest / medium-3-5 / large-4-0+ pass; large-3, small-2503/4, family models and deprecated magistral are rejected", () => {
    const inContract = [
      "mistral-small-latest",
      "mistral-medium-3-5-26-04",
      "mistral-medium-3-5",
      "mistral-large-4-0",
      "mistral-large-5",
    ];
    for (const m of inContract)
      assert.strictEqual(mistralReasoningEffortModel(m), true, `${m} supports reasoning_effort`);
    const out = [
      "mistral-large-3-25-12",
      "mistral-large-2407",
      "mistral-small-2503",
      "mistral-small-4-0-26-03",
      "mistral-nemo",
      "ministral-3b-2410",
      "ministral-8b-2410",
      "codestral-2501",
      "devstral-2512",
      "devstral-small-2505",
      "pixtral-large-2411",
      "magistral-medium-2507", // DEPRECATED native reasoner
      "magistral-small-2507", // DEPRECATED native reasoner
      "open-mistral-7b",
      "open-mixtral-8x7b",
    ];
    for (const m of out)
      assert.strictEqual(mistralReasoningEffortModel(m), false, `${m} is out of contract for reasoning_effort`);
    assert.strictEqual(mistralReasoningEffortModel(undefined), false);
  });

  it("buildTuningParams: tool turns on in-contract models get reasoning_effort:high; everything else stays byte-identical", () => {
    assert.deepStrictEqual(buildTuningParams("mistral", "mistral-medium-3-5-26-04", true), {
      reasoning_effort: "high",
    });
    assert.deepStrictEqual(buildTuningParams("mistral", "mistral-small-latest", true), { reasoning_effort: "high" });
    assert.deepStrictEqual(buildTuningParams("mistral", "mistral-large-4-0", true), { reasoning_effort: "high" });
    assert.deepStrictEqual(
      buildTuningParams("mistral", "mistral-medium-3-5-26-04", false),
      {},
      "chat turn: provider default",
    );
    assert.deepStrictEqual(
      buildTuningParams("mistral", "mistral-large-3-25-12", true),
      {},
      "large-3: field out of contract",
    );
    assert.deepStrictEqual(
      buildTuningParams("mistral", "magistral-medium-2507", true),
      {},
      "deprecated reasoner: never the param",
    );
    assert.deepStrictEqual(buildTuningParams("mistral", "codestral-2501", true), {}, "codestral: no contract");
    assert.deepStrictEqual(buildTuningParams("groq", "llama-x", true), {}, "untuned provider byte-identical");
  });

  it("parallel gate: openai only — mistral never fires (schema default is already true)", () => {
    assert.strictEqual(shouldUseParallelToolCalls("openai"), true);
    assert.strictEqual(shouldUseParallelToolCalls("mistral"), false, "absent = optimal; injecting is noise at best");
  });
});

// ── 2. content-chunks normalizer ───────────────────────────────────────────
describe("W5d normalizer — content-chunks.js (official ContentChunk[] shape)", () => {
  it("string passes through untouched; null/undefined → empty", () => {
    assert.deepStrictEqual(normalizeContentChunks("hello"), { content: "hello", reasoning: "" });
    assert.deepStrictEqual(normalizeContentChunks(null), { content: "", reasoning: "" });
    assert.deepStrictEqual(normalizeContentChunks(undefined), { content: "", reasoning: "" });
  });

  it("ThinkChunk + TextChunk array splits into reasoning / content", () => {
    const chunks = [
      {
        type: "thinking",
        thinking: [
          { type: "text", text: "step 1: parse" },
          { type: "text", text: " step 2: plan" },
        ],
      },
      { type: "text", text: "Answer is 42" },
    ];
    assert.deepStrictEqual(normalizeContentChunks(chunks), {
      content: "Answer is 42",
      reasoning: "step 1: parse step 2: plan",
    });
  });

  it("unknown chunk types are ignored, never stringified (forward-safe)", () => {
    const chunks = [
      { type: "tool_reference", id: "x" },
      { type: "reference", url: "https://…" },
      { type: "text", text: "final" },
      null,
      "junk",
    ];
    const out = normalizeContentChunks(chunks);
    assert.strictEqual(out.content, "final");
    assert.ok(!JSON.stringify(out).includes("tool_reference"), "objects must never leak into strings");
  });
});

// ── 3. wire level ──────────────────────────────────────────────────────────
describe("W5d wire — Mistral request body", () => {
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

  it("mistral TOOL turn (mistral-medium-3-5-26-04): reasoning_effort high; parallel_tool_calls / cache params / temperature / max_tokens all ABSENT", async () => {
    const engine = makeEngine();
    await engine._callOpenAICompatible(
      "sk-test",
      "mistral-medium-3-5-26-04",
      "mistral",
      [
        { role: "system", content: STATIC_PROMPT },
        { role: "user", content: "hi" },
      ],
      TOOLS,
      30000,
    );
    assert.strictEqual(captured.reasoning_effort, "high", "official guide: high for agentic/code on medium-3-5");
    assert.strictEqual(captured.parallel_tool_calls, undefined, "schema default true — absent = optimal");
    // [cache-audit 2026-12-06] keyed-auto: key rides as a best-effort routing hint over the
    // automatic prefix cache. Retention param stays off the wire (additionalProperties:false).
    assert.match(
      captured.prompt_cache_key,
      /^[a-f0-9]{32}$/,
      "mistral carries the prompt_cache_key routing hint (keyed-auto)",
    );
    assert.strictEqual(captured.prompt_cache_retention, undefined);
    assert.strictEqual(captured.temperature, undefined);
    assert.strictEqual(captured.max_tokens, undefined);
    assert.strictEqual(captured.tool_choice, "auto");
  });

  it("mistral TOOL turn (mistral-large-3-25-12): NO reasoning_effort (out of contract, additionalProperties:false = 400 risk)", async () => {
    const engine = makeEngine();
    await engine._callOpenAICompatible(
      "sk-test",
      "mistral-large-3-25-12",
      "mistral",
      [
        { role: "system", content: STATIC_PROMPT },
        { role: "user", content: "hi" },
      ],
      TOOLS,
      30000,
    );
    assert.strictEqual(captured.reasoning_effort, undefined, "large-3 has no documented contract for the field");
  });

  it("regression pin: cache contract for mistral — split applied + prompt_cache_key ONLY (keyed-auto, no retention)", async () => {
    const engine = makeEngine();
    const dynamicSystem = STATIC_PROMPT + "\n## MEMORY RECALL\n\n- fresh memory this turn\n- Timestamp: now";
    await engine._callOpenAICompatible(
      "sk-test",
      "mistral-medium-3-5-26-04",
      "mistral",
      [
        { role: "system", content: dynamicSystem },
        { role: "user", content: "hi" },
      ],
      TOOLS,
      30000,
    );
    // [cache-audit 2026-12-06] official schema lists prompt_cache_key as a
    // best-effort routing hint over the automatic prefix cache → keyed-auto.
    assert.match(
      captured.prompt_cache_key,
      /^[a-f0-9]{32}$/,
      "mistral carries the prompt_cache_key routing hint (keyed-auto)",
    );
    assert.strictEqual(
      captured.prompt_cache_retention,
      undefined,
      "prompt_cache_retention is NOT in Mistral's schema (additionalProperties:false) — must stay off the wire",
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

// ── 4. response level — ContentChunk[] through the tool loop ───────────────
describe("W5d response — ContentChunk[] normalization in _callProvider", () => {
  let originalFetch;
  let requests;

  beforeEach(() => {
    originalFetch = global.fetch;
    requests = [];
    let call = 0;
    global.fetch = async (_url, init) => {
      requests.push(JSON.parse(init.body));
      call += 1;
      if (call === 1) {
        // Tool-call turn with chunk-array content — the exact shape
        // reasoning_effort:"high" produces per the official schema.
        return jsonResponse({
          choices: [
            {
              message: {
                role: "assistant",
                content: [
                  { type: "thinking", thinking: [{ type: "text", text: "planning the shell call" }] },
                  { type: "text", text: "Running it now." },
                ],
                tool_calls: [
                  { id: "call_1", type: "function", function: { name: "shell_exec", arguments: '{"command":"ls"}' } },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        });
      }
      // Final turn: chunk-array text-only reply. Its text DECLARES completion: since #4924
      // (src/ai/engine-continue-decision.js) a sub-160-char reply after a tool round that does not
      // is treated as mid-task narration, the engine nudges and goes round again, and a stub that
      // repeats "All done — 2 files." never ends the loop (51 rounds, then "Too many tool call
      // rounds"). This suite was dark when #4924 landed (mis-excluded by the runner-marker scan).
      return jsonResponse({
        choices: [
          {
            message: {
              role: "assistant",
              content: [
                { type: "thinking", thinking: [{ type: "text", text: "verify then answer" }] },
                { type: "text", text: "TASK COMPLETE — all done, 2 files." },
              ],
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 20, completion_tokens: 6 },
      });
    };
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("chunk-array tool turn: W6 think-replay keeps FULL ContentChunk[] in mistral history; final reply extracts TextChunk", async () => {
    const engine = makeEngine();
    const result = await engine._callProvider(
      { provider: "mistral", key: "sk-test", model: "mistral-medium-3-5-26-04" },
      [
        { role: "system", content: STATIC_PROMPT },
        { role: "user", content: "list files" },
      ],
      TOOLS,
      [],
      30000,
    );
    assert.strictEqual(
      result.response,
      "TASK COMPLETE — all done, 2 files.",
      "TextChunk extracted — never stringified objects",
    );
    // Round 2 request carries the round-1 assistant message: content must be
    // the normalized STRING ("Running it now."), CoT dropped, no objects.
    const round2 = requests[1];
    const assistantMsg = round2.messages.find((m) => m.role === "assistant");
    assert.ok(assistantMsg, "assistant turn present in round-2 history");
    // [W6 m-579173a6] Official guidance (docs.mistral.ai/capabilities/
    // reasoning/): the FULL assistant message - ThinkChunk included - is
    // replayed into history (dropping it degrades multi-turn performance);
    // assistantReplayContent() keeps the raw ContentChunk[] for mistral.
    assert.ok(Array.isArray(assistantMsg.content), "mistral history stores the raw ContentChunk[] (W6 think-replay)");
    assert.strictEqual(assistantMsg.content.length, 2);
    assert.strictEqual(assistantMsg.content[0].type, "thinking");
    assert.strictEqual(assistantMsg.content[1].type, "text");
    assert.strictEqual(assistantMsg.content[1].text, "Running it now.");
    assert.ok(
      !JSON.stringify(round2.messages).includes("[object Object]"),
      "chunks serialized properly - never [object Object]",
    );
  });
});

// ── 5. stream level ────────────────────────────────────────────────────────
describe("W5d stream — ContentChunk[] deltas vs plain-string deltas", () => {
  it("array deltas: ThinkChunk → reasoningText, TextChunk → fullText (CoT never leaks)", async () => {
    const chunks = [
      'data: {"choices":[{"delta":{"content":[{"type":"thinking","thinking":[{"type":"text","text":"step: evaluate"}]}]}}]}\n\n',
      'data: {"choices":[{"delta":{"content":[{"type":"text","text":"Commit landed 12f212ec"}]}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
      "data: [DONE]\n\n",
    ];
    const result = await streamOpenAI(sseResponse(chunks), () => {}, null, null);
    assert.strictEqual(result.reasoningText, "step: evaluate");
    assert.strictEqual(result.fullText, "Commit landed 12f212ec");
    assert.ok(!result.fullText.includes("evaluate"), "CoT must never leak into history-persisted fullText");
  });

  it("string deltas: byte-identical regression (no double processing)", async () => {
    const chunks = [
      'data: {"choices":[{"delta":{"content":"plain "}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"answer"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
      "data: [DONE]\n\n",
    ];
    const result = await streamOpenAI(sseResponse(chunks), () => {}, null, null);
    assert.strictEqual(result.fullText, "plain answer");
    assert.strictEqual(result.reasoningText, "", "no CoT in plain string streams");
  });
});
