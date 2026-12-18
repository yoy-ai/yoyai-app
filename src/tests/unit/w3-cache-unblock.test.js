/**
 * w3-cache-unblock.test.js — W3 m-579173a6 wire-level proof that the
 * prompt-cache split is now registry-driven, not OpenAI-only.
 *
 * Three proofs:
 *  1. REGISTRY COVERAGE: every provider in TOOL_PROVIDERS_OPENAI has a
 *     deliberate cache mode (explicit/auto/none) — no provider falls through
 *     by accident; unknown ids default to "none" (u4's byte-identical spirit).
 *  2. WIRE: an "auto" provider that u4 never covered (groq / qwen / moonshot)
 *     gets the split (byte-stable static prefix at messages[0]) and receives
 *     ZERO OpenAI-only cache params.
 *  3. WIRE: openai ("explicit") keeps BOTH the split and prompt_cache_key +
 *     prompt_cache_retention — u4 behaviour unchanged for the explicit tier.
 *
 * No network, no API key: global.fetch is stubbed.
 */
/* eslint-disable no-undef */

const assert = require("node:assert");
// describe/it/beforeEach/afterEach come from vitest globals (vitest.config.js globals:true)
// (was require("node:test") — vitest cannot collect node:test suites: "No test suite found")

const { AIEngine: Engine } = require("../../ai/engine");
const {
  providerCacheMode,
  shouldSplitForCache,
  supportsExplicitCacheParams,
  PROVIDER_CACHE_PROFILES,
} = require("../../ai/provider-cache-profiles");

// ── helpers ────────────────────────────────────────────────────────────────
// [DEBT dup-owner] jsonResponse had 12 byte-identical copies across src/tests;
// the owner now lives in ./helpers/json-response.js.
const { jsonResponse } = require("./helpers/json-response");

function makeEngine() {
  return new Engine({
    dataDir: "",
    securityConfig: { lockedMode: false },
    toolExecutor: {
      execute: async () => ({ ok: true, result: "stub" }),
      getToolDefinitions: () => [],
    },
  });
}

const STATIC_PROMPT = [
  "You are YOY, the personal AI agent for your Boss.",
  "",
  "## IDENTITY",
  "Evidence-driven. Cite commit hashes and test counts.",
  "",
  "## OUTPUT RULES",
  "Reply in Markdown. Lead with the outcome.",
  "",
].join("\n");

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

// The exact set engine-helpers.js routes through the OpenAI-compat path.
const TOOL_PROVIDERS_OPENAI = [
  "openai",
  "minimax",
  "x-ai",
  "groq",
  "mistral",
  "deepseek",
  "zai-coding",
  "zai",
  "zhipu",
  "qwen",
  "moonshot",
  "qwen-coding",
  "zai-cn",
  "qwen-cn",
  "minimax-cn",
  "moonshot-cn",
  "deepseek-cn",
  // [W5h m-579173a6] cerebras + together joined the OpenAI-compat tool
  // loop (engine-helpers) — both carry deliberate cache modes
  // (cerebras keyed-auto / together auto) so the subset invariant holds.
  "cerebras",
  "together",
];

// ── 1. registry coverage ───────────────────────────────────────────────────
describe("W3 registry — every OpenAI-compat tool provider has a deliberate cache mode", () => {
  it("TOOL_PROVIDERS_OPENAI ⊆ PROVIDER_CACHE_PROFILES (no accidental fall-through to none)", () => {
    for (const p of TOOL_PROVIDERS_OPENAI) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(PROVIDER_CACHE_PROFILES, p),
        `${p} missing from PROVIDER_CACHE_PROFILES — every routed provider needs a deliberate mode`,
      );
    }
  });

  it("openai is the ONLY explicit tier (OpenAI-only params)", () => {
    assert.strictEqual(providerCacheMode("openai"), "explicit");
    for (const p of Object.keys(PROVIDER_CACHE_PROFILES)) {
      if (p === "openai") continue;
      assert.notStrictEqual(
        providerCacheMode(p),
        "explicit",
        `${p} must not be explicit (OpenAI-only params would hit a compat endpoint)`,
      );
    }
  });

  it("unknown providers default to none (byte-identical wire preserved)", () => {
    assert.strictEqual(providerCacheMode("totally-unknown"), "none");
    assert.strictEqual(providerCacheMode(undefined), "none");
    assert.strictEqual(providerCacheMode(null), "none");
    assert.strictEqual(shouldSplitForCache("nope"), false);
    assert.strictEqual(supportsExplicitCacheParams("nope"), false);
  });
});

// ── 2+3. wire level ────────────────────────────────────────────────────────
describe("W3 wire — auto providers get the split, none-mode stays byte-identical", () => {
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

  function dynamicSystem() {
    return STATIC_PROMPT + "\n## MEMORY RECALL\n\n- fresh memory this turn\n- Timestamp: now";
  }

  for (const provider of ["groq", "qwen", "moonshot"]) {
    it(`${provider} (auto): static prefix at [0], tail relocated, ZERO OpenAI cache params`, async () => {
      const engine = makeEngine();
      await engine._callOpenAICompatible(
        "sk-test",
        "test-model",
        provider,
        [
          { role: "system", content: dynamicSystem() },
          { role: "user", content: "hi" },
        ],
        TOOLS,
        30000,
      );

      assert.strictEqual(captured.prompt_cache_key, undefined, "no OpenAI params on a compat endpoint");
      assert.strictEqual(captured.prompt_cache_retention, undefined, "no OpenAI params on a compat endpoint");
      const msgs = captured.messages;
      assert.strictEqual(msgs.length, 3, "tail relocated as its own system message");
      assert.strictEqual(msgs[0].content, STATIC_PROMPT + "\n", "messages[0] is the byte-stable static prefix");
      assert.ok(!msgs[0].content.includes("## MEMORY RECALL"), "cached block free of dynamic headings");
      assert.ok(msgs[1].content.startsWith("## MEMORY RECALL"), "dynamic tail sits before the user message");
      assert.strictEqual(msgs[2].role, "user");
    });
  }

  it("openai (explicit): split AND prompt_cache_key + prompt_cache_retention unchanged", async () => {
    const engine = makeEngine();
    await engine._callOpenAICompatible(
      "sk-test",
      "gpt-5.6",
      "openai",
      [
        { role: "system", content: dynamicSystem() },
        { role: "user", content: "hi" },
      ],
      TOOLS,
      30000,
    );

    const crypto = require("node:crypto");
    const expected = crypto
      .createHash("md5")
      .update((STATIC_PROMPT + "\n").slice(0, 4096), "utf8")
      .digest("hex");
    assert.strictEqual(captured.prompt_cache_key, expected, "cache key still = md5(static prefix)");
    assert.strictEqual(captured.prompt_cache_retention, "24h", "retention param intact");
    assert.strictEqual(captured.messages[0].content, STATIC_PROMPT + "\n", "split intact for openai");
  });
});
