/**
 * u4-prompt-cache.test.js — wire-level proof that the OpenAI prompt actually
 * gets a byte-stable cacheable prefix.
 *
 * Mission m-64380a85 unit u4 (B1: prompt caching). Three proofs:
 *
 *  1. REORDER: provider "openai" + system prompt with a dynamic heading
 *     (## MEMORY RECALL / ## TOPIC MAP / ...) → messages[0] shrinks to the
 *     static prefix, the dynamic tail is re-inserted as a system message
 *     directly BEFORE the last user message (order: static system → history →
 *     dynamic memory → query).
 *
 *  2. KEY STABILITY (the metric that was 0% before): two turns with the SAME
 *     static prompt but DIFFERENT dynamic tails (new memories, new timestamp)
 *     must produce the IDENTICAL prompt_cache_key. Before u4 the key hashed
 *     the full system string → different key every turn → cache shard thrash
 *     → provider prefix cache never hit.
 *
 *  3. ZERO REGRESSION: provider "deepseek"/"zai-coding" keep the message array
 *     byte-identical (no reorder, no prompt_cache_key). No-dynamic-heading
 *     system prompts pass through unchanged too.
 *
 * No network, no API key: global.fetch is stubbed.
 */
/* eslint-disable no-undef */

const assert = require("node:assert");
const { describe, it, beforeEach, afterEach } = require("node:test");

const { AIEngine: Engine } = require("../../ai/engine");
// jsonResponse: owner lives in ./helpers/json-response.js (dup-owner debt u4; was byte-identical local copy).
const { jsonResponse } = require("./helpers/json-response");

// ── helpers ────────────────────────────────────────────────────────────────
function assistantProse(text) {
  return {
    choices: [{ message: { role: "assistant", content: text }, finish_reason: "stop" }],
    usage: { prompt_tokens: 100, completion_tokens: 20 },
  };
}

function makeEngine() {
  return new Engine({
    dataDir: "",
    securityConfig: { lockedMode: false },
    toolExecutor: {
      execute: async () => ({ ok: true, result: "stub-tool-result" }),
      getToolDefinitions: () => [],
    },
  });
}

const STATIC_PROMPT = [
  "You are YOY, the personal AI agent for your Boss.",
  "",
  "## IDENTITY",
  "You speak the Boss's language (Cantonese by default). You are concise,",
  "evidence-driven, and you never stop mid-task to ask permission you already",
  "have. You cite commit hashes, test counts, and file paths as proof.",
  "",
  "## TOOLS",
  "Use read_file, shell_exec, patch_source_file and the other registered tools",
  "to do real work. Prefer acting over narrating. Batch independent tool calls",
  "when the provider allows parallel execution.",
  "",
  "## OUTPUT RULES",
  "Reply in Markdown. Lead with the outcome, then the evidence. Never pad.",
  "",
].join("\n");

function fullSystem(dynamicBody) {
  // Mimic the real per-turn tail YOY appends after the static prompt.
  return STATIC_PROMPT + "\n## MEMORY RECALL\n\n" + dynamicBody;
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

// ── tests ──────────────────────────────────────────────────────────────────
describe("u4 prompt caching — static/dynamic split reaches the wire", () => {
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

  it("openai: dynamic tail moves before the LAST user message, messages[0] stays static", async () => {
    const engine = makeEngine();
    const messages = [
      { role: "system", content: fullSystem("- Boss likes short reports\n- Timestamp: 2026-10-23T03:40:00Z") },
      { role: "user", content: "first question" },
      { role: "assistant", content: "first answer" },
      { role: "user", content: "second question" },
    ];

    await engine._callOpenAICompatible("sk-test", "gpt-5.6", "openai", messages, TOOLS, 30000);

    assert.ok(captured, "payload captured");
    const msgs = captured.messages;
    assert.strictEqual(msgs.length, 5, "one extra system message (the relocated tail)");

    // messages[0] = static prefix only (split lands right before "## MEMORY
    // RECALL", so the prefix keeps the separator newline) — no dynamic heading
    // inside the cached block.
    assert.strictEqual(msgs[0].role, "system");
    assert.strictEqual(msgs[0].content, STATIC_PROMPT + "\n", "messages[0] must equal the byte-stable static prefix");
    assert.ok(!msgs[0].content.includes("## MEMORY RECALL"), "cached block must not contain dynamic headings");

    // tail lands directly BEFORE the last user message
    assert.strictEqual(msgs[3].role, "system");
    assert.ok(msgs[3].content.startsWith("## MEMORY RECALL"), "dynamic tail re-inserted as its own system message");
    assert.strictEqual(msgs[4].role, "user");
    assert.strictEqual(msgs[4].content, "second question", "history order preserved");

    // cache key present and derived from the STATIC prefix (incl. separator nl)
    assert.ok(captured.prompt_cache_key, "prompt_cache_key present");
    const crypto = require("node:crypto");
    const expected = crypto
      .createHash("md5")
      .update((STATIC_PROMPT + "\n").slice(0, 4096), "utf8")
      .digest("hex");
    assert.strictEqual(captured.prompt_cache_key, expected, "cache key = md5(static prefix)");
  });

  it("openai: SAME static prompt + DIFFERENT dynamic tail ⇒ IDENTICAL prompt_cache_key (no shard thrash)", async () => {
    const engine = makeEngine();
    const turn1 = [
      { role: "system", content: fullSystem("- old memory A\n- Timestamp: 03:30:00Z") },
      { role: "user", content: "q1" },
    ];
    const turn2 = [
      { role: "system", content: fullSystem("- completely different new memory B\n- Timestamp: 03:45:00Z") },
      { role: "user", content: "q2" },
    ];

    await engine._callOpenAICompatible("sk-test", "gpt-5.6", "openai", turn1, TOOLS, 30000);
    const key1 = captured.prompt_cache_key;
    await engine._callOpenAICompatible("sk-test", "gpt-5.6", "openai", turn2, TOOLS, 30000);
    const key2 = captured.prompt_cache_key;

    assert.ok(key1 && key2, "both turns carry a cache key");
    assert.strictEqual(key1, key2, "cache key must be byte-stable across turns (this is the 0%-hit bug)");
  });

  // [W3 m-579173a6 2026-10-23] Gate unblocked: DeepSeek/GLM & co. now get the
  // static/dynamic split (their automatic prefix caches — DeepSeek kv_cache
  // "enabled by default ... no code changes", Groq, DashScope implicit — key
  // on the literal request prefix, which used to mutate every turn). They
  // must still receive ZERO OpenAI-only cache params (compat endpoints may
  // 400). The u4 byte-identical guarantee moves to "none"-mode providers.
  for (const provider of ["deepseek", "zai-coding"]) {
    it(`${provider}: split applies (static prefix at [0]) but NO prompt_cache_key params`, async () => {
      const engine = makeEngine();
      const messages = [
        { role: "system", content: fullSystem("- memory\n- Timestamp: now") },
        { role: "user", content: "hi" },
      ];

      await engine._callOpenAICompatible("sk-test", "glm-5.3-flash", provider, messages, TOOLS, 30000);

      assert.strictEqual(captured.prompt_cache_key, undefined, `${provider} must not receive OpenAI cache params`);
      assert.strictEqual(
        captured.prompt_cache_retention,
        undefined,
        `${provider} must not receive OpenAI cache params`,
      );
      const msgs = captured.messages;
      assert.strictEqual(msgs.length, 3, "one extra system message (the relocated tail)");
      assert.strictEqual(msgs[0].role, "system");
      assert.strictEqual(
        msgs[0].content,
        STATIC_PROMPT + "\n",
        `${provider} messages[0] = byte-stable static prefix (auto prefix cache)`,
      );
      assert.ok(!msgs[0].content.includes("## MEMORY RECALL"), "cached block must not contain dynamic headings");
      assert.strictEqual(msgs[1].role, "system");
      assert.ok(msgs[1].content.startsWith("## MEMORY RECALL"), "dynamic tail re-inserted before the user message");
      assert.strictEqual(msgs[2].role, "user");
    });
  }

  // [W5h m-579173a6 2026-10-23] together flipped none -> auto (official
  // docs.together.ai prompt-caching page: "automatic on serverless
  // inference... There's no parameter... to turn it on") — it now takes
  // the split like deepseek/zai-coding, and still receives ZERO cache
  // params (prompt_cache_key is guide-only there, not in the reference
  // schema).
  for (const provider of ["together"]) {
    it(`${provider}: [W5h] auto-mode split applies, NO prompt_cache_key (none->auto flip)`, async () => {
      const engine = makeEngine();
      const messages = [
        { role: "system", content: fullSystem("- memory\n- Timestamp: now") },
        { role: "user", content: "hi" },
      ];

      await engine._callOpenAICompatible(
        "sk-test",
        "meta-llama/Llama-3.3-70B-Instruct-Turbo",
        provider,
        messages,
        TOOLS,
        30000,
      );

      assert.strictEqual(captured.prompt_cache_key, undefined, `${provider} must not receive cache params`);
      assert.strictEqual(captured.prompt_cache_retention, undefined, `${provider} must not receive cache params`);
      const msgs = captured.messages;
      assert.strictEqual(msgs.length, 3, "one extra system message (the relocated tail)");
      assert.strictEqual(msgs[0].role, "system");
      assert.strictEqual(
        msgs[0].content,
        STATIC_PROMPT + "\n",
        `${provider} messages[0] = byte-stable static prefix (auto prefix cache)`,
      );
      assert.ok(!msgs[0].content.includes("## MEMORY RECALL"), "cached block must not contain dynamic headings");
      assert.strictEqual(msgs[1].role, "system");
      assert.ok(msgs[1].content.startsWith("## MEMORY RECALL"), "dynamic tail re-inserted before the user message");
      assert.strictEqual(msgs[2].role, "user");
    });
  }

  // [W3 m-579173a6] "none"-mode providers (no published auto-cache evidence)
  // keep the ORIGINAL u4 byte-identical guarantee until their w5 unit
  // wire-verifies a cache. Unknown providers default to "none" too.
  for (const provider of ["perplexity", "totally-unknown-provider"]) {
    it(`${provider}: message array byte-identical — no reorder, no prompt_cache_key (none mode)`, async () => {
      const engine = makeEngine();
      const sys = fullSystem("- memory\n- Timestamp: now");
      const messages = [
        { role: "system", content: sys },
        { role: "user", content: "hi" },
      ];
      const snapshot = JSON.stringify(messages);

      await engine._callOpenAICompatible("sk-test", "whatever-model", provider, messages, TOOLS, 30000);

      assert.strictEqual(captured.prompt_cache_key, undefined, `${provider} must not receive OpenAI cache params`);
      assert.strictEqual(
        JSON.stringify(captured.messages),
        snapshot,
        `${provider} message array untouched (none mode)`,
      );
    });
  }

  it("openai: system prompt WITHOUT a dynamic heading passes through unchanged (single system message)", async () => {
    const engine = makeEngine();
    const messages = [
      { role: "system", content: STATIC_PROMPT },
      { role: "user", content: "hi" },
    ];
    const snapshot = JSON.stringify(messages);

    await engine._callOpenAICompatible("sk-test", "gpt-5.6", "openai", messages, TOOLS, 30000);

    assert.strictEqual(JSON.stringify(captured.messages), snapshot, "no split when there is nothing dynamic to move");
    assert.ok(captured.prompt_cache_key, "cache key still derived from the whole (static) prompt");
  });
});
