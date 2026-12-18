/**
 * w5g-minimax.test.js — W5g m-579173a6 MiniMax family tuning,
 * wire-proven against the OFFICIAL platform.minimaxi.com docs (retrieved
 * 2026-10-23: 对话补全 /docs/api-reference/text-chat-openai, Prompt 缓存
 * /docs/api-reference/text-prompt-caching, 工具使用&交错思维链
 * /docs/guides/text-m3-function-call, 模型列表 /docs/faq/models, 错误码
 * /docs/api-reference/errorcode):
 *
 *  1. REGISTRY: minimax + minimax-cn pin toolTurnReasoningEffort:"low" +
 *     preservedThinking marker + streamOptionsIncludeUsage +
 *     defaultsVerified {sampling:"fixed", maxTokensField:
 *     "max_completion_tokens", interToolContext:"removed",
 *     toolChoice:"undocumented"}. NO temperature / max_tokens pins —
 *     sampling is platform-fixed ("传入的值不会生效") and max_completion_tokens
 *     has a documented RECOMMENDED value but no truncating absent-default
 *     (W5b GLM evidence bar).
 *  2. GATES: minimaxReasoningEffortModel / minimaxPreservedThinkingModel =
 *     MiniMax-M3.1* ONLY (official: "仅 MiniMax-M3.1-Flash 支持真正的思考深度
 *     调节，其他模型会忽略该字段"; replay contract documented on the M3.1-Flash
 *     agentic guide). MiniMax-M3 plain ignores effort; M2.x/M1/Text-01 are
 *     RETIRED (官方历史模型表 已下线).
 *  3. WIRE: MiniMax-M3.1-Flash tool turn carries reasoning_effort:"low"
 *     (default "max" over-deliberates; thinking is FORCED on — disabled 400s)
 *     and streamed calls carry stream_options.include_usage (contract,
 *     default false — final chunk carries usage incl.
 *     prompt_tokens_details.cached_tokens). MiniMax-M3 plain tool turn stays
 *     byte-lean: no effort, no sampling, no thinking pin (adaptive default).
 *  4. PRESERVED THINKING: MiniMax-M3.1-Flash tool-loop history carries
 *     reasoning_content back AS-IS (official guide: "包含 reasoning_content
 *     在内的完整 response_message 必须被保留在 Message History 中") while
 *     deepseek keeps the CoT-free shape, and MiniMax-M3 plain keeps the
 *     CoT-free shape too (no published replay contract).
 *  5. base_resp GUARD: MiniMax business errors ride HTTP 200 —
 *     base_resp.status_code !== 0 must throw (rate-limit 1002 / balance 1008
 *     / param 2013 no longer masquerade as empty successes). A clean 200
 *     (status_code 0) and other OpenAI-compat carriers stay unaffected.
 *  6. W3 regression pin: minimax split applies (auto mode ≥512 tokens),
 *     zero OpenAI explicit cache params — unchanged by W5g.
 *  7. Scope: retired M2.x ids stay gate-closed; non-minimax providers never
 *     gain anything from these entries.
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
const {
  buildTuningParams,
  getProviderTuning,
  minimaxReasoningEffortModel,
  minimaxPreservedThinkingModel,
  requiresPreservedThinking,
} = require("../../ai/provider-tuning");
const { supportsExplicitCacheParams, shouldSplitForCache } = require("../../ai/provider-cache-profiles");

// ── helpers (same fixtures as w5a–w5f) ─────────────────────────────────────
// [DEBT dup-owner] inline copy removed — single owner is ./helpers/json-response
// (same contract; its extra text() is read by no src/ai call site).
const { jsonResponse } = require("./helpers/json-response");

// ── 1. registry ────────────────────────────────────────────────────────────
describe("W5g registry — provider-tuning.js minimax entries", () => {
  it("minimax + minimax-cn pin the official MiniMax knobs ONLY", () => {
    for (const p of ["minimax", "minimax-cn"]) {
      const t = getProviderTuning(p);
      assert.ok(t, `${p} must have a tuning entry`);
      assert.strictEqual(
        t.toolTurnReasoningEffort,
        "low",
        `${p}: M3.1-Flash default effort "max" over-deliberates the agent loop`,
      );
      assert.strictEqual(
        t.preservedThinking,
        true,
        `${p}: M3.1-Flash Interleaved Thinking requires reasoning_content round-trip`,
      );
      assert.strictEqual(
        t.streamOptionsIncludeUsage,
        true,
        `${p}: stream_options.include_usage is contract (default false); final chunk carries usage + cached_tokens`,
      );
      assert.deepStrictEqual(
        t.defaultsVerified,
        {
          sampling: "fixed", // temperature 1 / top_p 0.95 — "传入的值不会生效"
          maxTokensField: "max_completion_tokens", // NOT max_tokens
          interToolContext: "removed", // M2-era param gone from M3 contract
          toolChoice: "undocumented", // not in the current param table (W6)
        },
        `${p}: absence pins verified against official docs`,
      );
      assert.strictEqual(t.temperature, undefined, `${p}: sampling fixed — never pin`);
      assert.strictEqual(t.maxTokens, undefined, `${p}: no truncating absent-default documented — never pin (W5b bar)`);
      assert.strictEqual(t.thinking, undefined, `${p}: adaptive is the all-model default — nothing to pin`);
      assert.strictEqual(t.enableThinking, undefined, `${p}: enable_thinking is Qwen's switch, not MiniMax's`);
      assert.strictEqual(
        t.reasoningEffort,
        undefined,
        `${p}: effort is hasTools-scoped (auto-cache has no documented effort coupling)`,
      );
      assert.strictEqual(
        t.promptCacheTtl,
        undefined,
        `${p}: cache is PASSIVE auto (≥512 tokens) — no TTL options field exists`,
      );
    }
  });
});

// ── 2. gates ───────────────────────────────────────────────────────────────
describe("W5g gates — minimaxReasoningEffortModel / minimaxPreservedThinkingModel", () => {
  it("effort contract: MiniMax-M3.1* in; M3 plain / retired M2.x / M1 / Text-01 out", () => {
    for (const m of ["MiniMax-M3.1-Flash", "MiniMax-M3.1"]) {
      assert.strictEqual(minimaxReasoningEffortModel(m), true, `${m} supports real effort adjustment`);
    }
    for (const m of [
      "MiniMax-M3",
      "MiniMax-M2.7",
      "MiniMax-M2.7-highspeed",
      "MiniMax-M2.5",
      "MiniMax-M2.1",
      "MiniMax-M2",
      "MiniMax-M1",
      "MiniMax-Text-01",
      "abab-6.5",
      "kimi-k3",
    ]) {
      assert.strictEqual(minimaxReasoningEffortModel(m), false, `${m} ignores the field or is retired`);
    }
  });

  it("preserved-thinking contract: MiniMax-M3.1* in; everything else out", () => {
    for (const m of ["MiniMax-M3.1-Flash", "MiniMax-M3.1"]) {
      assert.strictEqual(minimaxPreservedThinkingModel(m), true, `${m} requires reasoning_content replay`);
    }
    for (const m of ["MiniMax-M3", "MiniMax-M2.7", "MiniMax-M2", "MiniMax-M1"]) {
      assert.strictEqual(minimaxPreservedThinkingModel(m), false, `${m} has no published replay contract`);
    }
  });

  it("requiresPreservedThinking routes moonshot AND minimax through their gates", () => {
    assert.strictEqual(requiresPreservedThinking("minimax", "MiniMax-M3.1-Flash"), true);
    assert.strictEqual(requiresPreservedThinking("minimax-cn", "MiniMax-M3.1-Flash"), true);
    assert.strictEqual(
      requiresPreservedThinking("minimax", "MiniMax-M3"),
      false,
      "M3 plain: no published replay contract",
    );
    assert.strictEqual(requiresPreservedThinking("moonshot", "kimi-k3"), true, "w5f behaviour preserved");
    assert.strictEqual(requiresPreservedThinking("moonshot", "kimi-k2.6"), false);
    assert.strictEqual(requiresPreservedThinking("deepseek", "MiniMax-M3.1-Flash"), false, "wrong provider");
    assert.strictEqual(requiresPreservedThinking("minimax", "kimi-k3"), false, "wrong model");
  });
});

// ── 3. buildTuningParams ───────────────────────────────────────────────────
describe("W5g buildTuningParams — MiniMax knobs", () => {
  it("M3.1-Flash tool turn: reasoning_effort low; chat turn stays absent", () => {
    const tool = buildTuningParams("minimax", "MiniMax-M3.1-Flash", true, false);
    assert.strictEqual(tool.reasoning_effort, "low", "tool turn pins low (default max over-deliberates)");
    const chat = buildTuningParams("minimax", "MiniMax-M3.1-Flash", false, false);
    assert.strictEqual(chat.reasoning_effort, undefined, "chat turn keeps the provider default");
  });

  it("M3.1-Flash streamed: stream_options.include_usage rides along", () => {
    const p = buildTuningParams("minimax", "MiniMax-M3.1-Flash", true, true);
    assert.deepStrictEqual(p.stream_options, { include_usage: true }, "usage + cached_tokens live in the final chunk");
    assert.strictEqual(p.reasoning_effort, "low");
  });

  it("MiniMax-M3 plain tool turn: {} — no effort, no sampling, no thinking", () => {
    const p = buildTuningParams("minimax", "MiniMax-M3", true, false);
    assert.strictEqual(p.reasoning_effort, undefined, "M3 ignores the field — never send it");
    assert.strictEqual(p.temperature, undefined, "sampling fixed — any pin is a no-op at best");
    assert.strictEqual(p.thinking, undefined, "adaptive default — nothing to pin");
    assert.deepStrictEqual(p, {}, "M3 non-stream tool turn stays byte-lean");
    const ps = buildTuningParams("minimax-cn", "MiniMax-M3", true, true);
    assert.deepStrictEqual(Object.keys(ps).sort(), ["stream_options"], "M3 streamed: include_usage ONLY");
  });

  it("inter_tool_context is never resurrected", () => {
    for (const m of ["MiniMax-M3.1-Flash", "MiniMax-M3", "MiniMax-M2.7"]) {
      const p = buildTuningParams("minimax", m, true, true);
      assert.strictEqual(p.inter_tool_context, undefined, `${m}: param removed from the M3 contract`);
    }
  });
});

// ── 4+5. wire — request body, Preserved Thinking, base_resp guard ─────────
describe("W5g wire — MiniMax request body + Preserved Thinking + base_resp", () => {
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
          usage: {
            prompt_tokens: 10,
            completion_tokens: 5,
            total_tokens: 15,
            prompt_tokens_details: { cached_tokens: 157 },
          },
          base_resp: { status_code: 0, status_msg: "" },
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
        base_resp: { status_code: 0, status_msg: "" },
      });
    };
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("M3.1-Flash tool turn: body has reasoning_effort:low; history replays reasoning_content as-is", async () => {
    const engine = makeEngine();
    const result = await engine._callProvider(
      { provider: "minimax", key: "mm-test", model: "MiniMax-M3.1-Flash" },
      [
        { role: "system", content: STATIC_PROMPT },
        { role: "user", content: "ls this dir" },
      ],
      TOOLS,
      [],
      15000,
    );
    assert.ok(result.ok !== false, "tool loop completes");
    assert.ok(requests.length >= 2, "tool loop made ≥2 calls");
    const first = requests[0];
    assert.strictEqual(first.reasoning_effort, "low", "tool turn carries the effort pin");
    assert.strictEqual(first.temperature, undefined, "sampling fixed — never on the wire");
    assert.strictEqual(first.max_tokens, undefined, "no truncating default — nothing to pin");
    assert.strictEqual(first.inter_tool_context, undefined, "retired param never sent");
    assert.strictEqual(first.stream, false, "no onStream — non-stream path");
    const second = requests[1];
    const replayed = second.messages.find((m) => m.role === "assistant" && m.reasoning_content);
    assert.ok(replayed, "assistant history entry carries reasoning_content (Interleaved Thinking contract)");
    assert.strictEqual(replayed.reasoning_content, "user wants ls; call shell_exec", "replayed AS-IS");
  });

  it("MiniMax-M3 plain: no effort on the wire AND no reasoning_content replay", async () => {
    const engine = makeEngine();
    await engine._callProvider(
      { provider: "minimax", key: "mm-test", model: "MiniMax-M3" },
      [
        { role: "system", content: STATIC_PROMPT },
        { role: "user", content: "ls this dir" },
      ],
      TOOLS,
      [],
      15000,
    );
    for (const r of requests) {
      assert.strictEqual(r.reasoning_effort, undefined, "M3 ignores the field — absent");
    }
    const second = requests[1];
    const replayed = second.messages.find((m) => m.role === "assistant" && m.reasoning_content);
    assert.strictEqual(replayed, undefined, "no replay contract on M3 plain — CoT-free shape");
  });

  it("base_resp business error (HTTP 200) throws instead of faking success", async () => {
    global.fetch = async () =>
      jsonResponse({
        base_resp: { status_code: 1002, status_msg: "触发限流" },
      });
    const engine = makeEngine();
    await assert.rejects(
      () =>
        engine._callProvider(
          { provider: "minimax", key: "mm-test", model: "MiniMax-M3.1-Flash" },
          [
            { role: "system", content: STATIC_PROMPT },
            { role: "user", content: "ls this dir" },
          ],
          TOOLS,
          [],
          15000,
        ),
      /MiniMax API error 1002/,
      "rate-limited 200 must surface as an error",
    );
  });

  it("clean base_resp 0 passes; other compat carriers unaffected by the guard", async () => {
    const engine = makeEngine();
    const result = await engine._callProvider(
      { provider: "minimax-cn", key: "mm-test", model: "MiniMax-M3.1-Flash" },
      [
        { role: "system", content: STATIC_PROMPT },
        { role: "user", content: "ls this dir" },
      ],
      TOOLS,
      [],
      15000,
    );
    assert.ok(result, "status_code 0 flows through normally (minimax-cn endpoint)");
  });
});

// ── 6. W3 regression pin ───────────────────────────────────────────────────
describe("W5g W3 regression — minimax cache profile unchanged", () => {
  it("minimax + minimax-cn stay auto-mode: split applies, zero explicit cache params", () => {
    for (const p of ["minimax", "minimax-cn"]) {
      assert.strictEqual(
        shouldSplitForCache(p),
        true,
        `${p}: passive auto-cache ≥512 tokens — W3 split gives the byte-stable prefix`,
      );
      assert.strictEqual(supportsExplicitCacheParams(p), false, `${p}: no prompt_cache_key/retention on the wire`);
    }
  });
});
