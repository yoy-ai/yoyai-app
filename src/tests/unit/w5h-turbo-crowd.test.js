/**
 * w5h-turbo-crowd.test.js — W5h m-579173a6 turbo crowd tuning
 * (groq / cerebras / together), wire-proven against the OFFICIAL docs
 * (retrieved 2026-10-23 by the 18:43 verifier pass + this pass re-verify):
 *
 *  1. REGISTRY: groq pins toolTurnReasoningEffort:"low" (gpt-oss-only
 *     contract) + defaultsVerified absence pins (reasoningFormat
 *     never-send — "Must be set to either parsed or hidden when using tool
 *     calling"; includeReasoning exclusive; samplingN 1-only). cerebras
 *     pins "low" (gpt-oss default medium / qwen-3.8-27b default high =
 *     Qwen-native xhigh over-deliberates) + the OFFICIAL native-param BAN
 *     ("Do not send Qwen-native parameters such as disable_reasoning,
 *     enable_thinking, preserve_thinking, or thinking_budget") + clear_
 *     thinking default-preserve. together is a documented-absence entry
 *     (no hybrid registry models; max_tokens "Typical default: unset").
 *  2. GATES: groqReasoningEffortModel = openai/gpt-oss* ONLY (registry
 *     groq ids keep the vendor prefix; llama family, qwq, r1-distill, mixtral,
 *     gemma2 out of contract). cerebrasReasoningEffortModel =
 *     gpt-oss* + qwen-3.8-27b (no vendor prefix on cerebras ids);
 *     llama3.1-8b / qwen-3-235b non-reasoning.
 *  3. WIRE: groq openai/gpt-oss-120b tool turn carries
 *     reasoning_effort:"low" and NEVER reasoning_format; groq
 *     llama-3.3-70b tool turn carries NOTHING. cerebras gpt-oss-120b +
 *     qwen-3.8-27b tool turns carry "low"; cerebras llama3.1-8b carries
 *     NOTHING. together ANY visible model carries NO reasoning fields,
 *     NO max_tokens, NO enable_thinking (isolation from W5e qwen pin).
 *  4. W3 regression: groq + cerebras stay auto-mode (split applies, zero
 *     explicit params); together stays none-mode (byte-identical).
 *
 * No network, no API key: global.fetch is stubbed.
 */
/* eslint-disable no-undef */

const assert = require("node:assert");
/* eslint-disable no-undef */
// describe, it, beforeEach, afterEach come from vitest globals (vitest.config.js globals:true)
// (was require("node:test") — vitest cannot collect node:test suites)

const { makeEngine } = require("./helpers/engine-fixture");
const {
  buildTuningParams,
  getProviderTuning,
  groqReasoningEffortModel,
  cerebrasReasoningEffortModel,
} = require("../../ai/provider-tuning");
const {
  supportsExplicitCacheParams,
  shouldSplitForCache,
  supportsCacheKeyHint,
} = require("../../ai/provider-cache-profiles");

// ── helpers (same fixtures as w5a–w5g) ─────────────────────────────────────
// [DEBT dup-owner] inline copy removed — single owner is ./helpers/json-response
// (same contract; its extra text() is read by no src/ai call site).
const { jsonResponse } = require("./helpers/json-response");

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

// ── 1. registry ────────────────────────────────────────────────────────────
describe("W5h registry — provider-tuning.js turbo-crowd entries", () => {
  it("groq pins the gpt-oss-only effort knob + absence pins ONLY", () => {
    const t = getProviderTuning("groq");
    assert.ok(t, "groq must have a tuning entry");
    assert.strictEqual(
      t.toolTurnReasoningEffort,
      "low",
      "gpt-oss effort contract; default (medium on 120b) over-deliberates the agent loop",
    );
    assert.deepStrictEqual(
      t.defaultsVerified,
      {
        reasoningFormat: "never-send", // parsed|hidden required with tools; default already parsed — sending anything is risk without gain
        includeReasoning: "exclusive", // mutually exclusive with reasoning_format
        samplingN: "1-only", // n=1 only, 400 otherwise
      },
      "groq absence pins verified against console.groq.com/docs/reasoning",
    );
    assert.strictEqual(t.reasoningEffort, undefined, "effort is hasTools-scoped, not all-turns");
    assert.strictEqual(t.temperature, undefined, "no platform-locked sampling documented — never pin");
    assert.strictEqual(t.maxTokens, undefined, "no truncating absent-default documented — never pin (W5b bar)");
    assert.strictEqual(t.thinking, undefined, "no thinking switch on groq");
    assert.strictEqual(t.enableThinking, undefined, "enable_thinking is Qwen-compatible-mode's switch, not groq's");
    assert.strictEqual(t.preservedThinking, undefined, "no replay contract documented");
    assert.strictEqual(
      t.streamOptionsIncludeUsage,
      undefined,
      "groq returns usage by default — no include_usage pin documented",
    );
  });

  it("cerebras pins the documented effort surface + the OFFICIAL native-param ban", () => {
    const t = getProviderTuning("cerebras");
    assert.ok(t, "cerebras must have a tuning entry");
    assert.strictEqual(
      t.toolTurnReasoningEffort,
      "low",
      "qwen-3.8-27b default high (=Qwen xhigh) over-deliberates; gpt-oss default medium trimmed for decisive tool calls",
    );
    assert.deepStrictEqual(
      t.defaultsVerified,
      {
        nativeQwenParams: "banned", // OFFICIAL: disable_reasoning/enable_thinking/preserve_thinking/thinking_budget must NOT be sent
        reasoningFormat: "never-send", // default already separated/parsed per model
        clearThinking: "default-preserve", // false/omitted preserves historical assistant reasoning — omit
      },
      "cerebras absence pins verified against inference-docs.cerebras.ai",
    );
    assert.strictEqual(t.temperature, undefined, "no sampling pins documented");
    assert.strictEqual(
      t.maxTokens,
      undefined,
      "reasoning tokens bill into max_completion_tokens; no truncating absent-default → never pin",
    );
    assert.strictEqual(
      t.enableThinking,
      undefined,
      "Cerebras officially bans enable_thinking — the W5e qwen pin must NOT leak here",
    );
    assert.strictEqual(t.thinking, undefined, "no thinking switch on cerebras");
    assert.strictEqual(
      t.preservedThinking,
      undefined,
      "assistant.reasoning replay is the documented multi-turn default; no replay marker needed",
    );
  });

  it("together is a documented-absence entry — registry sells no hybrid models", () => {
    const t = getProviderTuning("together");
    assert.ok(t, "together must have a tuning entry");
    assert.deepStrictEqual(
      t.defaultsVerified,
      {
        hybridSwitch: "absent-from-registry", // body.reasoning={enabled} — no hybrid models sold today
        reasoningEffort: "absent-from-registry", // gpt-oss-120b-only on together; not in registry
        maxTokens: "unset-default", // "Typical default: unset" — never pin
        deepseekR1: "think-tags-in-content", // <think> in content; W5d stripper path
      },
      "together absence pins verified against docs.together.ai parameters + reasoning pages",
    );
    assert.strictEqual(t.toolTurnReasoningEffort, undefined, "no registry model accepts the field");
    assert.strictEqual(t.reasoningEffort, undefined, "no registry model accepts the field");
    assert.strictEqual(t.temperature, undefined, "full OpenAI-style sampling surface — no pins");
    assert.strictEqual(t.maxTokens, undefined, "unset default — never pin");
    assert.strictEqual(t.preservedThinking, undefined, "no separate reasoning field except R1-in-content");
  });
});

// ── 2. gates ───────────────────────────────────────────────────────────────
describe("W5h gates — groqReasoningEffortModel / cerebrasReasoningEffortModel", () => {
  it("groq effort gate: openai/gpt-oss* in; every other registry model out", () => {
    assert.strictEqual(
      groqReasoningEffortModel("openai/gpt-oss-120b"),
      true,
      "documented effort model (registry id keeps vendor prefix)",
    );
    assert.strictEqual(groqReasoningEffortModel("openai/gpt-oss-20b"), true, "documented effort model");
    assert.strictEqual(
      groqReasoningEffortModel("openai/gpt-oss-safeguard-20b"),
      true,
      "forward-open gpt-oss* snapshot family",
    );
    assert.strictEqual(
      groqReasoningEffortModel("llama-3.3-70b-versatile"),
      false,
      "llama: no effort contract documented",
    );
    assert.strictEqual(
      groqReasoningEffortModel("meta-llama/llama-4-maverick-17b-128e-instruct"),
      false,
      "llama-4: no effort contract",
    );
    assert.strictEqual(
      groqReasoningEffortModel("qwen-qwq-32b"),
      false,
      "thinking-only reasoner — out of effort contract",
    );
    assert.strictEqual(groqReasoningEffortModel("qwen/qwen3-32b"), false, "not documented for the field on groq");
    assert.strictEqual(
      groqReasoningEffortModel("deepseek-r1-distill-llama-70b"),
      false,
      "r1-distill reasons via content tags",
    );
    assert.strictEqual(groqReasoningEffortModel("mixtral-8x7b-32768"), false, "non-reasoning");
    assert.strictEqual(groqReasoningEffortModel("gemma2-9b-it"), false, "non-reasoning");
    assert.strictEqual(
      groqReasoningEffortModel("gpt-oss-120b"),
      false,
      "groq ids need the openai/ prefix — bare id is not a groq model",
    );
  });

  it("cerebras effort gate: gpt-oss* + qwen-3.8-27b in; non-reasoning out", () => {
    assert.strictEqual(
      cerebrasReasoningEffortModel("gpt-oss-120b"),
      true,
      "default medium, cannot disable — 'low' is the documented trim",
    );
    assert.strictEqual(
      cerebrasReasoningEffortModel("gpt-oss-20b"),
      true,
      "same contract (hidden in registry, still sold via API)",
    );
    assert.strictEqual(
      cerebrasReasoningEffortModel("qwen-3.8-27b"),
      true,
      "default high = Qwen-native xhigh — over-deliberates tool turns",
    );
    assert.strictEqual(cerebrasReasoningEffortModel("qwen-3.8-27b-0925"), true, "forward-open snapshot family");
    assert.strictEqual(cerebrasReasoningEffortModel("llama3.1-8b"), false, "non-reasoning model");
    assert.strictEqual(cerebrasReasoningEffortModel("qwen-3-235b-a22b-instruct-2507"), false, "non-reasoning model");
    assert.strictEqual(
      cerebrasReasoningEffortModel("kimi-k2.7-code"),
      false,
      "customer-trials model: effort accepted-but-ignored — pin nothing",
    );
  });
});

// ── 3. buildTuningParams ──────────────────────────────────────────────────
describe("W5h buildTuningParams — turbo-crowd knobs", () => {
  it("groq gpt-oss tool turn: effort low; chat turn absent; llama: nothing", () => {
    assert.deepStrictEqual(
      buildTuningParams("groq", "openai/gpt-oss-120b", true, false),
      { reasoning_effort: "low" },
      "tool turn carries exactly the effort pin",
    );
    assert.deepStrictEqual(
      buildTuningParams("groq", "openai/gpt-oss-120b", false, false),
      {},
      "chat turn: no pins (no cache/effort coupling documented)",
    );
    assert.deepStrictEqual(
      buildTuningParams("groq", "llama-3.3-70b-versatile", true, false),
      {},
      "llama tool turn: gate keeps the field off the wire",
    );
  });

  it("cerebras tool turns: effort low on gpt-oss + qwen-3.8-27b; llama nothing", () => {
    assert.deepStrictEqual(buildTuningParams("cerebras", "gpt-oss-120b", true, false), { reasoning_effort: "low" });
    assert.deepStrictEqual(buildTuningParams("cerebras", "qwen-3.8-27b", true, false), { reasoning_effort: "low" });
    assert.deepStrictEqual(
      buildTuningParams("cerebras", "llama3.1-8b", true, false),
      {},
      "non-reasoning: nothing on the wire",
    );
    assert.deepStrictEqual(buildTuningParams("cerebras", "gpt-oss-120b", false, false), {}, "chat turn absent");
  });

  it("together: any registry model returns {} — byte-identical wire", () => {
    for (const m of [
      "meta-llama/Llama-3.3-70B-Instruct-Turbo",
      "Qwen/Qwen3-235B-A22B-Instruct-Turbo",
      "nvidia/Llama-3.1-Nemotron-70B-Instruct-HF",
      "deepseek-ai/DeepSeek-R1",
      "flux-1-pro",
    ]) {
      assert.deepStrictEqual(buildTuningParams("together", m, true, false), {}, `${m}: absence entry, zero pins`);
      assert.deepStrictEqual(
        buildTuningParams("together", m, true, true),
        {},
        `${m} streamed: still zero pins (no include_usage contract)`,
      );
    }
  });
});

// ── 4. wire — engine request bodies ────────────────────────────────────────
describe("W5h wire — engine request bodies", () => {
  let originalFetch;
  let requests;

  beforeEach(() => {
    originalFetch = global.fetch;
    requests = [];
    global.fetch = async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return jsonResponse({
        choices: [{ message: { role: "assistant", content: "Done." }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      });
    };
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  // ── one owner for the wire arm shape ──────────────────────────────────────
  // Every arm in this block drives the SAME request: boot the engine, one tool
  // turn carrying the shared TOOLS array, an empty toolCallLog and the 15s arm
  // timeout, then read the captured body. Each arm used to hand-write that
  // messages array plus the TOOLS/[]/15000 tail on its own, so an arm could
  // drift the prompt text or the timeout and still pass its own assertions.
  async function toolTurnBody({ provider, key, model }) {
    const engine = makeEngine();
    const result = await engine._callProvider(
      { provider, key, model },
      [
        { role: "system", content: "You are YOY." },
        { role: "user", content: "run ls" },
      ],
      TOOLS,
      [],
      15000,
    );
    return { result, body: requests[0] };
  }

  it("groq gpt-oss-120b tool turn: reasoning_effort low, NEVER reasoning_format/n", async () => {
    const { result, body } = await toolTurnBody({ provider: "groq", key: "gq-test", model: "openai/gpt-oss-120b" });
    assert.ok(result.ok !== false, "call completes");
    assert.ok(requests.length >= 1, "request made");
    assert.strictEqual(body.reasoning_effort, "low", "documented effort pin rides the tool turn");
    assert.strictEqual(
      body.reasoning_format,
      undefined,
      "never send — default already parsed under tools; raw+tools is a hard 400",
    );
    assert.strictEqual(body.include_reasoning, undefined, "mutually exclusive with reasoning_format — never combined");
    assert.strictEqual(body.n, undefined, "n=1 only — never sent");
    assert.strictEqual(body.temperature, undefined, "no sampling pin");
    assert.strictEqual(body.prompt_cache_key, undefined, "auto mode: zero cache params on the wire");
  });

  it("groq llama tool turn: NO reasoning_effort on the wire (gate holds)", async () => {
    const { body } = await toolTurnBody({ provider: "groq", key: "gq-test", model: "llama-3.3-70b-versatile" });
    assert.strictEqual(body.reasoning_effort, undefined, "llama is out of the effort contract — field stays off");
    assert.strictEqual(body.reasoning_format, undefined, "nothing to send");
  });

  it("cerebras qwen-3.8-27b tool turn: reasoning_effort low, NO enable_thinking (ban holds)", async () => {
    const { body } = await toolTurnBody({ provider: "cerebras", key: "cb-test", model: "qwen-3.8-27b" });
    assert.strictEqual(body.reasoning_effort, "low", "default high (=Qwen xhigh) trimmed for decisive tool calls");
    assert.strictEqual(
      body.enable_thinking,
      undefined,
      "OFFICIAL BAN: Qwen-native params must never be sent to cerebras",
    );
    assert.strictEqual(body.thinking, undefined, "no thinking switch");
    assert.strictEqual(body.clear_thinking, undefined, "default-preserve — omit");
    assert.ok(body.prompt_cache_key, "keyed-auto: schema routing hint rides the wire");
    assert.strictEqual(body.prompt_cache_retention, undefined, "retention NOT in the cerebras schema — never sent");
  });

  it("together Llama-3.3 tool turn: byte-lean body — no reasoning/max_tokens/enable_thinking", async () => {
    const { body } = await toolTurnBody({
      provider: "together",
      key: "tg-test",
      model: "meta-llama/Llama-3.3-70B-Instruct-Turbo",
    });
    assert.strictEqual(body.reasoning_effort, undefined, "no hybrid registry model — field never sent");
    assert.strictEqual(body.reasoning, undefined, "hybrid switch absent from registry");
    assert.strictEqual(body.max_tokens, undefined, "unset default — never pin");
    assert.strictEqual(body.enable_thinking, undefined, "together is not Qwen compatible-mode");
    assert.strictEqual(body.temperature, undefined, "no pins");
  });
});

// ── 5. W3 regression — cache profiles unchanged ───────────────────────────
describe("W5h W3 cache profiles — turbo crowd final modes (wire-verified)", () => {
  it("groq auto; cerebras keyed-auto (split+key, never retention); together auto (official prompt-caching flip)", () => {
    assert.strictEqual(shouldSplitForCache("groq"), true, "groq auto: split applies");
    assert.strictEqual(supportsExplicitCacheParams("groq"), false, "groq: zero explicit cache params");
    // [W5h layer] cerebras = keyed-auto: apiref chat-completions schema declares
    // prompt_cache_key "optional routing hint... available for all models" +
    // "Prompt caching works automatically when this field is omitted".
    assert.strictEqual(shouldSplitForCache("cerebras"), true, "cerebras: split applies (auto cache)");
    assert.strictEqual(supportsExplicitCacheParams("cerebras"), false, "cerebras: never prompt_cache_retention");
    assert.strictEqual(supportsCacheKeyHint("cerebras"), true, "cerebras: schema-contract key hint allowed");
    // [W5h layer] together flipped none→auto: official prompt-caching page —
    // "automatic on serverless inference and dedicated model inference.
    // There's no parameter... to turn it on"; entries last ~1h, fleet-shared.
    assert.strictEqual(shouldSplitForCache("together"), true, "together auto: byte-stable split is the only lever");
    assert.strictEqual(supportsExplicitCacheParams("together"), false, "together: no schema params — nothing rides");
    assert.strictEqual(supportsCacheKeyHint("together"), false, "guide-only key, not in reference schema — stays off");
  });
});
