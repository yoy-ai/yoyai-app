/**
 * w4-anthropic-refine.test.js — Anthropic wire-level refine proof (mission
 * m-579173a6 unit w4).
 *
 * Proves on the wire (global.fetch stubbed, no network):
 *
 *  1. 1-HOUR CACHE TTL: claude-4/5-era models get cache_control
 *     { type:"ephemeral", ttl:"1h" } on BOTH the cached system block and the
 *     last tool block. YOY's cadence (10-min heartbeat, gaps > 5 min) never
 *     hits the default 5-minute TTL — every gap rewrote the prefix at full
 *     price. ttl:"1h" is GA on the Messages API (no beta header).
 *
 *  2. TTL CONSISTENCY: every cache_control in one request carries the SAME
 *     shape (Anthropic rejects mixed TTLs) — all sites share the central
 *     anthropicCacheControl() helper.
 *
 *  3. LEGACY ZERO REGRESSION: pre-4-era Claude (claude-3-5-*) supports ONLY
 *     the 5-minute TTL — sending ttl:"1h" 400s there. They keep plain
 *     { type:"ephemeral" }.
 *
 *  4. THINKING CAP ON TOOL TURNS: 4/5-era reasoning models get capped
 *     extended thinking budget_tokens 2048 (the Anthropic equivalent of the
 *     OpenAI reasoning_effort=medium cap) with max_tokens 16384 (must exceed
 *     budget). Legacy models / one-shot: no thinking field, max_tokens 8192.
 *
 *  5. PARALLEL TOOL USE: YOY sends no disable_parallel_tool_use anywhere —
 *     Anthropic's default (parallel use ENABLED) applies.
 *
 * Style: vitest globals (converted from node:test — vitest cannot collect node:test suites).
 */
/* eslint-disable no-undef */
// test come from vitest globals (vitest.config.js globals:true)
// (was require("node:test") — vitest cannot collect node:test suites)
const assert = require("node:assert");

const { AIEngine: Engine } = require("../../ai/engine");
const {
  anthropicCacheControl,
  buildAnthropicThinking,
  ANTHROPIC_THINKING_TOOL_BUDGET,
} = require("../../ai/engine-helpers");

// ── helpers ────────────────────────────────────────────────────────────────
function anthropicText(text) {
  return {
    id: "msg_test",
    type: "message",
    role: "assistant",
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    usage: { input_tokens: 10, output_tokens: 5 },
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

const TOOLS = [
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a file by path",
      parameters: {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "shell_exec",
      description: "Run a shell command",
      parameters: {
        type: "object",
        properties: { command: { type: "string" } },
        required: ["command"],
      },
    },
  },
];

// >200 chars static prompt + a dynamic heading → computePromptCacheSplit
// splits before "## MEMORY RECALL" (split path, 2 system blocks).
const LONG_STATIC = [
  "You are YOY, the personal AI agent for your Boss.",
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
  // [W1110 2026-11-10] FILLER — makes the static head clear the model's REAL
  // minimum cacheable block. These wire tests only ever asserted TTL CONSISTENCY;
  // they used a ~450-char prompt, which was shorter than every Claude family
  // minimum (512/1024/2048/4096 TOKENS ≈ 2048–16384 chars). The old flat
  // ">200 chars" gate in provider-adapters still attached a marker there, so the
  // assertions passed — but Anthropic silently ignores a marker under the
  // minimum, i.e. the fixtures were pinning a DEAD MARKER, not real caching.
  // Same reason src/tests/unit/a109-anthropic-min-cache-gate.test.js exists.
  // 40 × 140 = 5600 chars of stable text → above 4096 (Sonnet/Claude-3.5 1024-tok
  // families) so the split + single-block paths are exercised for real.
  ...Array.from(
    { length: 40 },
    (_, i) =>
      `Section ${i + 1}: this paragraph is stable session text that never changes between turns; it exists so the cacheable prefix is long enough to actually be cached by the provider.`,
  ),
].join("\n");

function splitSystem(dynamic) {
  return LONG_STATIC + "## MEMORY RECALL\n" + dynamic;
}

// >200 chars, NO dynamic heading → single-block cacheable path.
const PLAIN_SYSTEM = LONG_STATIC + "No dynamic sections in this prompt at all, just stable text.";

// ── unit level: the central helper ─────────────────────────────────────────

test("w4 unit: anthropicCacheControl gives 1h TTL to 4/5-era models", () => {
  for (const m of ["claude-sonnet-4-20250514", "claude-opus-4-1", "claude-haiku-4-5", "claude-5-sonnet"]) {
    assert.deepStrictEqual(
      anthropicCacheControl(m),
      { type: "ephemeral", ttl: "1h" },
      `${m} should get the 1-hour TTL`,
    );
  }
});

test("w4 unit: legacy Claude keeps plain ephemeral (5-minute TTL only, ttl field would 400)", () => {
  for (const m of ["claude-3-5-sonnet-20241022", "claude-3-5-haiku-20241022", "claude-2-1"]) {
    const cc = anthropicCacheControl(m);
    assert.deepStrictEqual(cc, { type: "ephemeral" }, `${m} must NOT carry ttl`);
    assert.strictEqual(cc.ttl, undefined, `${m} ttl field absent`);
  }
});

test("w4 unit: thinking cap budget 2048 == OpenAI reasoning_effort=medium equivalent", () => {
  assert.strictEqual(ANTHROPIC_THINKING_TOOL_BUDGET, 2048);
  assert.deepStrictEqual(buildAnthropicThinking("claude-sonnet-4-20250514", true), {
    thinking: { type: "enabled", budget_tokens: 2048 },
    max_tokens: 16384, // must exceed budget_tokens per Anthropic Thinking docs
  });
  assert.strictEqual(buildAnthropicThinking("claude-sonnet-4-20250514", false), null, "one-shot: no thinking field");
  assert.strictEqual(buildAnthropicThinking("claude-3-5-sonnet-20241022", true), null, "legacy: no thinking field");
});

// ── wire level: what actually leaves the process ───────────────────────────

// ── SINGLE OWNER for the wire-capture harness ──
// Was hand-copied into all 3 wire arms. Installs the fetch stub, runs one
// _callAnthropic turn, ALWAYS restores global.fetch, and returns the captured
// request payload (asserting it non-null), so a leaked stub or a dropped
// capture can no longer be fixed in one arm and forgotten in the other two.
async function captureAnthropicPayload({ model, messages, tools }) {
  const engine = makeEngine();
  let captured = null;
  const realFetch = global.fetch;
  global.fetch = async (_url, init) => {
    captured = JSON.parse(init.body);
    return { ok: true, status: 200, json: async () => anthropicText("ok"), headers: { get: () => null } };
  };
  try {
    await engine._callAnthropic("sk-ant-test", model, messages, tools, 30000);
  } finally {
    global.fetch = realFetch;
  }
  assert.ok(captured, "payload captured");
  return captured;
}

test("w4 wire: claude-sonnet-4 — ttl 1h on system block AND last tool, identical shape", async () => {
  const captured = await captureAnthropicPayload({
    model: "claude-sonnet-4-20250514",
    messages: [
      { role: "system", content: splitSystem("- memory item\n- ts 2026-10-23T13:07:00Z") },
      { role: "user", content: "do the thing" },
    ],
    tools: TOOLS,
  });
  // split path: system = [cached prefix block, dynamic tail block]
  assert.ok(Array.isArray(captured.system), "system is a block array (split path)");
  assert.deepStrictEqual(
    captured.system[0].cache_control,
    { type: "ephemeral", ttl: "1h" },
    "system cached block carries ttl 1h",
  );
  // last tool block cached too — SAME ttl (mixed TTLs are rejected)
  const lastTool = captured.tools[captured.tools.length - 1];
  assert.deepStrictEqual(lastTool.cache_control, { type: "ephemeral", ttl: "1h" }, "last tool carries ttl 1h");
  assert.deepStrictEqual(
    captured.system[0].cache_control,
    lastTool.cache_control,
    "TTL identical across every cache_control site",
  );
  // thinking cap on a tool turn
  assert.deepStrictEqual(captured.thinking, { type: "enabled", budget_tokens: 2048 });
  assert.strictEqual(captured.max_tokens, 16384);
  // parallel tool use stays at the API default (enabled) — no opt-out field
  for (const t of captured.tools) {
    assert.strictEqual(t.disable_parallel_tool_use, undefined, "no disable_parallel_tool_use on any tool");
  }
});

test("w4 wire: claude-3-5-sonnet legacy — plain ephemeral, no ttl anywhere, max_tokens 8192, no thinking", async () => {
  const captured = await captureAnthropicPayload({
    model: "claude-3-5-sonnet-20241022",
    messages: [
      { role: "system", content: PLAIN_SYSTEM },
      { role: "user", content: "do the thing" },
    ],
    tools: TOOLS,
  });
  // single-block cacheable path
  assert.ok(Array.isArray(captured.system), "system is a block array");
  assert.deepStrictEqual(captured.system[0].cache_control, { type: "ephemeral" }, "legacy: plain ephemeral, NO ttl");
  const lastTool = captured.tools[captured.tools.length - 1];
  assert.deepStrictEqual(lastTool.cache_control, { type: "ephemeral" }, "legacy tool block: plain ephemeral");
  assert.strictEqual(
    JSON.stringify(captured.system[0].cache_control),
    JSON.stringify(lastTool.cache_control),
    "legacy TTL shape consistent",
  );
  // legacy: no thinking field, original max_tokens preserved
  assert.strictEqual(captured.thinking, undefined, "legacy models must not receive thinking");
  assert.strictEqual(captured.max_tokens, 8192);
  for (const t of captured.tools) {
    assert.strictEqual(t.disable_parallel_tool_use, undefined, "parallel tool use default applies");
  }
});

test("w4 wire: claude-sonnet-4 one-shot (no tools) — thinking stays off, system still 1h-cached", async () => {
  const captured = await captureAnthropicPayload({
    model: "claude-sonnet-4-20250514",
    messages: [
      { role: "system", content: PLAIN_SYSTEM },
      { role: "user", content: "just answer" },
    ],
    tools: [],
  });
  assert.strictEqual(captured.thinking, undefined, "one-shot: no thinking cap");
  assert.strictEqual(captured.max_tokens, 8192, "one-shot keeps default max_tokens");
  assert.deepStrictEqual(
    captured.system[0].cache_control,
    { type: "ephemeral", ttl: "1h" },
    "cache TTL upgrade applies even without tools",
  );
});
