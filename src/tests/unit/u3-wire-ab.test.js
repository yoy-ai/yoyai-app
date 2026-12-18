/**
 * u3-wire-ab.test.js — A/B proof that the OpenAI stall fixes actually reach the wire.
 *
 * Mission m-64380a85 unit u3. Two independent proofs:
 *
 *  PART A (wire level): capture the real JSON body built by _callOpenAICompatible.
 *    - provider "openai"  → parallel_tool_calls:true + reasoning_effort on tool turns
 *    - provider "deepseek"/"zai-coding" → NEITHER param (compat endpoints may 400)
 *
 *  PART B (loop level): drive the REAL agent loop (processMessage) with a fake
 *    transport that answers in prose twice, then calls a tool, then answers.
 *    Before u2 the loop surrendered the turn on the first prose answer (that is
 *    the "says stuff, then stops doing" bug). After u2 the nudge must appear in
 *    the messages of the 3rd request and the run must reach completion.
 *
 * No network, no API key needed: global.fetch is stubbed.
 */
/* eslint-disable no-undef */

const assert = require("node:assert");
// vitest globals: true — describe/it/beforeEach/afterEach injected (C256: was node:test require, vitest v4 CJS require() throws)

const { AIEngine: Engine } = require("../../ai/engine");
// jsonResponse: owner lives in ./helpers/json-response.js (dup-owner debt u3; was byte-identical local copy).
const { jsonResponse } = require("./helpers/json-response");

function assistantProse(text) {
  return {
    choices: [
      {
        message: { role: "assistant", content: text },
        finish_reason: "stop",
      },
    ],
    usage: { prompt_tokens: 100, completion_tokens: 20 },
  };
}

function assistantToolCall(name, args) {
  return {
    choices: [
      {
        message: {
          role: "assistant",
          content: "",
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              function: { name, arguments: JSON.stringify(args) },
            },
          ],
        },
        finish_reason: "tool_calls",
      },
    ],
    usage: { prompt_tokens: 120, completion_tokens: 30 },
  };
}

function makeEngine() {
  return new Engine({
    dataDir: "",
    securityConfig: { lockedMode: false },
    toolExecutor: {
      execute: async () => ({ ok: true, result: "stub-tool-result" }),
      getToolDefinitions: () => [
        {
          type: "function",
          function: {
            name: "shell_exec",
            description: "run a shell command",
            parameters: {
              type: "object",
              properties: { command: { type: "string" } },
              required: ["command"],
            },
          },
        },
      ],
    },
  });
}

// ── PART A: wire level ─────────────────────────────────────────────────────
describe("u3 A/B — parallel_tool_calls + reasoning_effort reach the wire", () => {
  let originalFetch;
  let captured;

  beforeEach(() => {
    originalFetch = global.fetch;
    captured = null;
    global.fetch = async (_url, init) => {
      captured = JSON.parse(init.body);
      return jsonResponse(assistantProse("ok"));
    };
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  const systemMsg = [{ role: "system", content: "STATIC SYSTEM PROMPT" }];
  const tools = [
    {
      type: "function",
      function: {
        name: "shell_exec",
        description: "run a shell command",
        parameters: { type: "object", properties: {}, required: [] },
      },
    },
  ];

  it("openai: sends parallel_tool_calls:true and prompt_cache_key", async () => {
    const engine = makeEngine();
    await engine._callOpenAICompatible(
      "sk-test",
      "gpt-5.6",
      "openai",
      [...systemMsg, { role: "user", content: "hi" }],
      tools,
      30000,
    );

    assert.ok(captured, "payload captured");
    assert.strictEqual(captured.parallel_tool_calls, true, "parallel_tool_calls must be true for openai");
    assert.strictEqual(captured.tool_choice, "auto");
    assert.ok(captured.prompt_cache_key, "prompt_cache_key must be present (cache shard routing)");
    assert.strictEqual(captured.prompt_cache_retention, "24h");
  });

  it("openai reasoning model on a tool turn caps deliberation (reasoning_effort)", async () => {
    const engine = makeEngine();
    await engine._callOpenAICompatible(
      "sk-test",
      "gpt-5.6",
      "openai",
      [...systemMsg, { role: "user", content: "hi" }],
      tools,
      30000,
    );
    assert.strictEqual(captured.reasoning_effort, "medium", "tool turns pin reasoning_effort=medium");
  });

  for (const provider of ["deepseek", "zai-coding", "qwen"]) {
    it(`${provider}: sends NEITHER parallel_tool_calls NOR reasoning_effort`, async () => {
      const engine = makeEngine();
      await engine._callOpenAICompatible(
        "sk-test",
        "glm-5.3-flash",
        provider,
        [...systemMsg, { role: "user", content: "hi" }],
        tools,
        30000,
      );
      assert.strictEqual(captured.parallel_tool_calls, undefined, `${provider} must not receive parallel_tool_calls`);
      // [W5i fix] u3 predates the per-provider tuning waves. deepseek has
      // pinned toolTurnReasoningEffort:"low" since W5a (reasoner reasoning_
      // content handled, effort low = official tool-loop guidance); zai-coding
      // pins thinking via the W5b zai entry; qwen pins enable_thinking:false
      // via W5e. The absence pin that still holds for ALL of them is
      // parallel_tool_calls (openai-only field).
      if (provider === "deepseek") {
        assert.strictEqual(captured.reasoning_effort, "low", "deepseek tool turns pin reasoning_effort=low (W5a)");
      } else {
        assert.strictEqual(captured.reasoning_effort, undefined, `${provider} must not receive reasoning_effort`);
      }
      assert.ok(captured.tools && captured.tools.length === 1, "tools still sent");
    });
  }
});

// ── PART B: loop level (the actual stall) ──────────────────────────────────
describe("u3 loop — anti-stall nudge rescues a prose-only turn", () => {
  let originalFetch;
  let bodies;

  beforeEach(() => {
    originalFetch = global.fetch;
    bodies = [];
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("openai: prose, prose, then tool call, then answer — run completes and nudge was sent", async () => {
    const engine = makeEngine();
    const script = [
      assistantProse("Sure, I will get started on that."),
      assistantProse("Here is my plan: first I will check the files."),
      assistantToolCall("shell_exec", { command: "echo hi" }),
      assistantProse("All done."),
    ];
    global.fetch = async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      const next = script[Math.min(bodies.length - 1, script.length - 1)];
      return jsonResponse(next);
    };

    const result = await engine.processMessage(
      "please finish the task",
      "STATIC SYSTEM",
      [{ provider: "openai", model: "gpt-5.6", key: "sk-test" }],
      { timeout: 30000 },
    );

    assert.ok(bodies.length >= 3, `expected >=3 model calls, got ${bodies.length}`);

    const nudgeSent = bodies.some((b) =>
      (b.messages || []).some(
        (m) => typeof m.content === "string" && /Do not stop to summarize or ask for permission/i.test(m.content),
      ),
    );
    assert.ok(nudgeSent, "anti-stall nudge must be injected into a later request");

    const toolFired = bodies.some((b) => (b.tools || []).length > 0);
    assert.ok(toolFired, "tools must stay available so the model can act");

    assert.ok(
      result &&
        (result.response !== undefined || result.text !== undefined || result.content !== undefined || result.data),
      "loop returns a result instead of throwing/surrendering",
    );
  });
});
