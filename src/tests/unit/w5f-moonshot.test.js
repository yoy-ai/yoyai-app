/**
 * w5f-moonshot.test.js — W5f m-579173a6 Moonshot Kimi family tuning,
 * wire-proven against the OFFICIAL platform.kimi.ai docs (retrieved
 * 2026-10-23: Model Parameter Reference /api/models-overview, Thinking
 * Models /guide/use-thinking-models, Reasoning Effort
 * /guide/use-reasoning-effort, K3 Tool Calling Best Practices
 * /guide/kimi-k3-tool-calling-best-practice):
 *
 *  1. REGISTRY: moonshot + moonshot-cn pin reasoningEffort:"low" +
 *     preservedThinking marker + defaultsVerified.sampling:"fixed".
 *     NO temperature/max_tokens/thinking/enableThinking pins — Kimi
 *     sampling is FIXED ("passing any other value returns an error") and
 *     thinking is a K2.6-only field (k3 must NOT carry it).
 *  2. GATES: moonshotReasoningEffortModel = kimi-k3* ONLY (k2.6 /
 *     k2.7-code / k2.5 / v1 out of contract). moonshotPreservedThinkingModel
 *     = kimi-k3* + kimi-k2.7-code* (incl. -highspeed; k2.6 excluded — its
 *     thinking.keep defaults null → drop).
 *  3. WIRE: kimi-k3 carries reasoning_effort:"low" on EVERY turn (Model
 *     Parameter Reference: "切换档位会破坏前缀缓存命中" — switching tiers breaks
 *     prefix-cache hits — NOT hasTools-scoped like W5a/c/d) and NEVER
 *     carries temperature / thinking. k3 also pins prompt_cache_options=
 *     {mode:"implicit",ttl:"1h"} (context-caching guide: omitted default
 *     5m; >5m intervals → 1h; k3-only cache write) and streamed turns set
 *     stream_options.include_usage (usage/cache detail in final chunk).
 *     kimi-k2.6 tool turn stays byte-lean: no reasoning_effort, no thinking,
 *     no sampling pins, no OpenAI-only cache params (W3 auto).
 *  4. PRESERVED THINKING (non-stream): kimi-k3 tool-loop history carries
 *     reasoning_content back AS-IS (official: "pass the complete assistant
 *     message ... as-is, including reasoning_content"); deepseek V4 joined that
 *     camp on 2026-10-27 (P3-34) while V3-era ids keep the strip path, so the
 *     provider gate below is deepseekPreservedThinkingModel()` instead of a
 *     blanket "deepseek never replays" rule (that line used to read:)
 *     the historical CoT-free shape (opposite contracts, same engine).
 *  5. STREAM: reasoning_content SSE deltas reconstruct into
 *     message.reasoning_content (Preserved Thinking round-trip) — and the
 *     same engine path stays shape-identical for a non-preserved provider.
 *  6. W3 regression pin: moonshot split applies (auto mode), zero OpenAI
 *     cache params — unchanged by W5f.
 *  7. Scope: non-moonshot providers never gain reasoning_effort from this
 *     entry (deepseek stays hasTools-scoped "low").
 *
 * No network, no API key: global.fetch is stubbed.
 */
/* eslint-disable no-undef */

const assert = require("node:assert");
/* eslint-disable no-undef */
// describe, it, beforeEach, afterEach come from vitest globals (vitest.config.js globals:true)
// (was require("node:test") — vitest cannot collect node:test suites)

// [DEBT dup-owner] fixture trio single owner: ./helpers/engine-fixture.js
const { makeEngine, sseResponse, STATIC_PROMPT, TOOLS } = require("./helpers/engine-fixture");
const {
  buildTuningParams,
  getProviderTuning,
  moonshotReasoningEffortModel,
  moonshotPreservedThinkingModel,
  moonshotPreservedThinking,
} = require("../../ai/provider-tuning");
const { supportsExplicitCacheParams, shouldSplitForCache } = require("../../ai/provider-cache-profiles");

// ── helpers (same fixtures as w5a–w5e) ─────────────────────────────────────
// [DEBT dup-owner] jsonResponse had 12 byte-identical copies across src/tests;
// the owner now lives in ./helpers/json-response.js.
const { jsonResponse } = require("./helpers/json-response");

// ── 1. registry ────────────────────────────────────────────────────────────
describe("W5f registry — provider-tuning.js moonshot entries", () => {
  it("moonshot + moonshot-cn pin the official Kimi knobs ONLY", () => {
    for (const p of ["moonshot", "moonshot-cn"]) {
      const t = getProviderTuning(p);
      assert.ok(t, `${p} must have a tuning entry`);
      assert.strictEqual(t.reasoningEffort, "low", `${p}: default "max" over-deliberates the agent loop`);
      assert.strictEqual(t.preservedThinking, true, `${p}: k3/k2.7-code require reasoning_content round-trip`);
      assert.deepStrictEqual(
        t.defaultsVerified,
        { sampling: "fixed" },
        `${p}: temperature/top_p/n/penalties are FIXED — passing values errors`,
      );
      assert.strictEqual(t.temperature, undefined, `${p}: sampling fixed — never pin`);
      assert.strictEqual(t.maxTokens, undefined, `${p}: no truncating default documented — never pin`);
      assert.strictEqual(
        t.thinking,
        undefined,
        `${p}: thinking is a K2.6-only switch — YOY pins nothing (k2.6 default enabled; k3 must NOT carry it)`,
      );
      assert.strictEqual(t.enableThinking, undefined, `${p}: enable_thinking is Qwen's switch, not Kimi's`);
      assert.strictEqual(t.toolTurnReasoningEffort, undefined, `${p}: Kimi effort is all-turns, not hasTools-scoped`);
      assert.strictEqual(
        t.streamOptionsIncludeUsage,
        true,
        `${p}: usage + cache detail only in the final SSE chunk with include_usage (context-caching guide)`,
      );
      assert.strictEqual(
        t.promptCacheTtl,
        "1h",
        `${p}: omitted default 5m; official >5m-interval guidance is 1h; k3-only cache write`,
      );
    }
  });
});

// ── 2. gates ───────────────────────────────────────────────────────────────
describe("W5f gates — moonshotReasoningEffortModel / moonshotPreservedThinkingModel", () => {
  it("reasoning_effort contract: kimi-k3 in; k2.6 / k2.7-code / k2.5 / v1 out", () => {
    for (const m of ["kimi-k3", "kimi-k3-turbo", "kimi-k3.1-preview"]) {
      assert.strictEqual(moonshotReasoningEffortModel(m), true, `${m} accepts reasoning_effort`);
    }
    for (const m of [
      "kimi-k2.6",
      "kimi-k2.7-code",
      "kimi-k2.7-code-highspeed",
      "kimi-k2.5",
      "kimi-k2-0905-preview",
      "kimi-k2-thinking",
      "moonshot-v1-auto",
      "deepseek-v4-pro",
    ]) {
      assert.strictEqual(
        moonshotReasoningEffortModel(m),
        false,
        `${m} must NOT receive reasoning_effort (param "Not supported" there)`,
      );
    }
  });

  it("Preserved Thinking contract: k3 + k2.7-code series in; k2.6 / k2.5 / v1 out", () => {
    for (const m of ["kimi-k3", "kimi-k3-preview", "kimi-k2.7-code", "kimi-k2.7-code-highspeed"]) {
      assert.strictEqual(moonshotPreservedThinkingModel(m), true, `${m} requires reasoning_content round-trip`);
    }
    for (const m of ["kimi-k2.6", "kimi-k2.5", "kimi-k2-thinking", "moonshot-v1-auto", "qwq-32b"]) {
      assert.strictEqual(moonshotPreservedThinkingModel(m), false, `${m} has no Preserved-Thinking contract`);
    }
  });

  it("moonshotPreservedThinking combines provider marker + model gate", () => {
    assert.strictEqual(moonshotPreservedThinking("moonshot", "kimi-k3"), true);
    assert.strictEqual(moonshotPreservedThinking("moonshot-cn", "kimi-k2.7-code"), true);
    assert.strictEqual(
      moonshotPreservedThinking("moonshot", "kimi-k2.6"),
      false,
      "k2.6 thinking.keep defaults null → drop",
    );
    assert.strictEqual(moonshotPreservedThinking("deepseek", "kimi-k3"), false, "wrong provider");
    assert.strictEqual(moonshotPreservedThinking("moonshot", "deepseek-v4-pro"), false, "wrong model");
  });
});

// ── 3. buildTuningParams ───────────────────────────────────────────────────
describe("W5f buildTuningParams — Kimi knobs", () => {
  it("kimi-k3: reasoning_effort low on EVERY turn (cache-invalidating param — not hasTools-scoped)", () => {
    for (const hasTools of [true, false]) {
      for (const isStreaming of [true, false]) {
        const p = buildTuningParams("moonshot", "kimi-k3", hasTools, isStreaming);
        assert.strictEqual(
          p.reasoning_effort,
          "low",
          `hasTools=${hasTools} stream=${isStreaming}: official doc pins effort before the conversation starts`,
        );
      }
    }
  });

  it("kimi-k2.6 tool turn: {} — no reasoning_effort, no thinking, no sampling pins", () => {
    const p = buildTuningParams("moonshot", "kimi-k2.6", true, false);
    assert.strictEqual(p.reasoning_effort, undefined, "k2.6: reasoning_effort Not supported");
    assert.strictEqual(p.thinking, undefined, "k2.6 default is {enabled} — no pin needed");
    assert.strictEqual(p.temperature, undefined, "sampling fixed — any pin errors");
    assert.deepStrictEqual(p, {}, "k2.6 non-stream tool turn stays byte-lean");
    // k2.6 cannot cache-write (official FAQ) — the TTL pin must stay OFF;
    // streamed calls still get include_usage (usage lives in final chunk).
    const ps = buildTuningParams("moonshot", "kimi-k2.6", true, true);
    assert.strictEqual(ps.prompt_cache_options, undefined, "k2.6: Cache Write unsupported — no TTL pin");
    assert.deepStrictEqual(ps.stream_options, { include_usage: true }, "k2.6 streamed: usage pin still applies");
    assert.deepStrictEqual(Object.keys(ps).sort(), ["stream_options"], "k2.6 streamed tool turn: include_usage ONLY");
  });

  it("kimi-k3: prompt_cache_options {implicit,1h} on every turn (omitted default 5m < YOY cadence)", () => {
    for (const hasTools of [true, false]) {
      for (const isStreaming of [true, false]) {
        const p = buildTuningParams("moonshot", "kimi-k3", hasTools, isStreaming);
        assert.deepStrictEqual(
          p.prompt_cache_options,
          { mode: "implicit", ttl: "1h" },
          `hasTools=${hasTools} stream=${isStreaming}: official context-caching guide — >5m intervals pick 1h; mode supports implicit only`,
        );
      }
    }
  });
});

// ── 4+5. wire — request body & Preserved Thinking round-trip ───────────────
describe("W5f wire — Kimi request body + Preserved Thinking history", () => {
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
        return jsonResponse({
          choices: [
            {
              message: {
                role: "assistant",
                content: "Running it.",
                reasoning_content: "user wants ls; call shell_exec",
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
      // [un-dark 2026-12-18] The final reply must DECLARE completion ("TASK COMPLETE"): since #4924
      // (src/ai/engine-continue-decision.js) a sub-160-char reply after a tool round that does not
      // is treated as mid-task narration, the engine nudges and goes round again, and a stub that
      // repeats "Done — 3 files." never ends the loop (51 rounds, then "Too many tool call rounds").
      // This suite was dark when #4924 landed (mis-excluded by the runner-marker scan).
      return jsonResponse({
        choices: [{ message: { role: "assistant", content: "TASK COMPLETE — Done: 3 files." }, finish_reason: "stop" }],
        usage: { prompt_tokens: 20, completion_tokens: 6 },
      });
    };
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("kimi-k3 non-stream: body carries reasoning_effort:low + history feeds reasoning_content back as-is", async () => {
    const engine = makeEngine();
    const result = await engine._callProvider(
      { provider: "moonshot", key: "sk-test", model: "kimi-k3" },
      [
        { role: "system", content: STATIC_PROMPT },
        { role: "user", content: "ls this dir" },
      ],
      TOOLS,
      [],
      30000,
    );
    assert.ok(/Done/.test(result.response), "tool loop completed");
    assert.strictEqual(requests.length, 2, "tool round + final round");
    // Request 1: tool turn
    assert.strictEqual(requests[0].reasoning_effort, "low", "official effort pin (default max)");
    assert.strictEqual(requests[0].temperature, undefined, "FIXED sampling — never send");
    assert.strictEqual(requests[0].top_p, undefined);
    assert.strictEqual(requests[0].thinking, undefined, "k3 must NOT carry the K2.x thinking switch");
    assert.strictEqual(requests[0].tool_choice, "auto", "safe on every Kimi model (required 400s on k2.x)");
    assert.deepStrictEqual(
      requests[0].prompt_cache_options,
      { mode: "implicit", ttl: "1h" },
      "k3 cache TTL pin (take-over fact refresh)",
    );
    assert.strictEqual(
      requests[1].prompt_cache_options?.ttl,
      "1h",
      "TTL constant across turns — TTL locks at first write; mid-session switching wastes the paid write",
    );
    // Request 2: round-tripped history
    const hist = requests[1].messages;
    const roundTripped = hist.find((m) => m.role === "assistant" && Array.isArray(m.tool_calls));
    assert.ok(roundTripped, "assistant tool-call message present in history");
    assert.strictEqual(
      roundTripped.reasoning_content,
      "user wants ls; call shell_exec",
      "Preserved Thinking: reasoning_content must be passed back AS-IS (official requirement)",
    );
    // effort consistent across turns (cache invalidation guard)
    assert.strictEqual(
      requests[1].reasoning_effort,
      "low",
      "effort pinned on the final turn too — switching mid-session invalidates prefix cache",
    );
  });

  // [P3-34 2026-10-27] This assertion used to pin the OPPOSITE: DeepSeek history
  // had to stay CoT-free. That was true for deepseek-reasoner (V3 era) and is
  // now factually wrong for V4 — official guide (api-docs.deepseek.com/guides/
  // thinking_mode, retrieved 2026-10-27): "If the request carries the tools
  // parameter: the reasoning_content of all previous turns should be passed
  // back to the API and will be concatenated into the context." YOY always
  // sends tools, so the old shape 400s every multi-turn V4 call with "The
  // reasoning_content in the thinking mode must be passed back to the API".
  // The V3-era ids keep the strip path — covered by p3-34.
  it("deepseek-v4-pro same scenario: history DOES carry reasoning_content (V4 tool-turn contract)", async () => {
    const engine = makeEngine();
    await engine._callProvider(
      { provider: "deepseek", key: "sk-test", model: "deepseek-v4-pro" },
      [
        { role: "system", content: STATIC_PROMPT },
        { role: "user", content: "ls this dir" },
      ],
      TOOLS,
      [],
      30000,
    );
    assert.strictEqual(requests.length, 2);
    const hist = requests[1].messages;
    const roundTripped = hist.find((m) => m.role === "assistant" && Array.isArray(m.tool_calls));
    assert.ok(roundTripped, "assistant tool-call message present");
    assert.strictEqual(
      roundTripped.reasoning_content,
      "user wants ls; call shell_exec",
      "DeepSeek V4 REQUIRES reasoning_content fed back once tools are present",
    );
  });

  it("kimi-k2.6 tool turn: byte-lean body (no reasoning_effort / thinking / sampling / cache params)", async () => {
    const engine = makeEngine();
    await engine._callOpenAICompatible(
      "sk-test",
      "kimi-k2.6",
      "moonshot",
      [
        { role: "system", content: STATIC_PROMPT },
        { role: "user", content: "hi" },
      ],
      TOOLS,
      30000,
    );
    const body = requests[0];
    assert.strictEqual(body.reasoning_effort, undefined, "k2.6: Not supported");
    assert.strictEqual(body.thinking, undefined, "k2.6 default {enabled} — absent is the official example shape");
    assert.strictEqual(body.temperature, undefined, "FIXED — any value errors");
    assert.strictEqual(body.top_p, undefined);
    assert.strictEqual(body.parallel_tool_calls, undefined, "no Kimi-documented knob — stays absent");
    assert.strictEqual(body.prompt_cache_key, undefined, "W3 auto mode");
    assert.strictEqual(body.prompt_cache_retention, undefined);
    assert.strictEqual(
      body.prompt_cache_options,
      undefined,
      "k2.6: Cache Write unsupported (official FAQ) — no TTL pin",
    );
    assert.strictEqual(body.tool_choice, "auto");
  });
});

// ── 6. stream — Preserved Thinking SSE round-trip ──────────────────────────
describe("W5f stream — reasoning_content reconstruction", () => {
  it("kimi-k3 streamed tool turn: SSE reasoning_content → history reasoning_content (non-stream r2 proves the loop)", async () => {
    const originalFetch = global.fetch;
    const requests = [];
    let call = 0;
    try {
      global.fetch = async (_url, init) => {
        requests.push(JSON.parse(init.body));
        call += 1;
        if (call === 1) {
          return sseResponse([
            'data: {"choices":[{"delta":{"reasoning_content":"Need the directory listing. "}}]}\n\n',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"shell_exec","arguments":""}}]}}]}\n\n',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"command\\":\\"ls\\"}"}}]}}]}\n\n',
            'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
            "data: [DONE]\n\n",
          ]);
        }
        // completion declared, so the engine ends the turn here (#4924 contract - see the wire suite above)
        return jsonResponse({
          choices: [
            { message: { role: "assistant", content: "TASK COMPLETE — Done: 3 files." }, finish_reason: "stop" },
          ],
          usage: { prompt_tokens: 20, completion_tokens: 6 },
        });
      };
      const engine = makeEngine(() => {});
      const result = await engine._callProvider(
        { provider: "moonshot", key: "sk-test", model: "kimi-k3" },
        [
          { role: "system", content: STATIC_PROMPT },
          { role: "user", content: "ls this dir" },
        ],
        TOOLS,
        [],
        30000,
      );
      assert.ok(/Done/.test(result.response), "streamed tool round + final round completed");
      const hist = requests[1].messages;
      const roundTripped = hist.find((m) => m.role === "assistant" && Array.isArray(m.tool_calls));
      assert.ok(roundTripped, "assistant tool-call message present after streamed round");
      assert.strictEqual(
        roundTripped.reasoning_content,
        "Need the directory listing. ",
        "streamed reasoning_content must survive the reconstruction and round-trip (Preserved Thinking)",
      );
      assert.strictEqual(requests[0].reasoning_effort, "low", "streamed tool turn keeps the effort pin");
      assert.deepStrictEqual(
        requests[0].stream_options,
        { include_usage: true },
        "context-caching guide: full usage/cache detail needs include_usage (final chunk)",
      );
      assert.strictEqual(requests[0].prompt_cache_options?.ttl, "1h", "TTL pin rides streamed turns too");
    } finally {
      global.fetch = originalFetch;
    }
  });
});

// ── 7. W3 regression + scope pins ──────────────────────────────────────────
describe("W5f regression — W3 auto-cache pin + non-moonshot scope", () => {
  it("moonshot stays W3 auto mode: split applies, zero OpenAI cache params", () => {
    assert.strictEqual(supportsExplicitCacheParams("moonshot"), false, "auto mode — no explicit params");
    assert.strictEqual(shouldSplitForCache("moonshot"), true, "auto mode still splits (byte-stable prefix)");
  });

  it("deepseek keeps its hasTools-scoped effort — W5f never widens it", () => {
    assert.strictEqual(
      buildTuningParams("deepseek", "deepseek-v4-pro", false, false).reasoning_effort,
      undefined,
      "deepseek chat turn: no effort",
    );
    assert.strictEqual(
      buildTuningParams("deepseek", "deepseek-v4-pro", true, false).reasoning_effort,
      "low",
      "deepseek tool turn: effort low (W5a pin intact)",
    );
  });
});
