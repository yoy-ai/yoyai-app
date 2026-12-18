/**
 * w1/w2 — provider-native.js wire-level tests (mission m-579173a6)
 *
 * Proves EVERY byte we put on the wire for Google Gemini and Cohere, and that
 * their native responses are normalised into the OpenAI `choices` shape the
 * shared engine tool loop consumes (so history / tools / streaming actually
 * work — the pre-audit code shipped one flattened text blob, no tools).
 *
 * Style: vitest globals (converted from node:test — vitest cannot collect node:test suites).
 */

/* eslint-disable no-undef */
// test() comes from vitest globals (vitest.config.js globals:true)
// (was require("node:test") — vitest cannot collect node:test suites)
const assert = require("node:assert");
const native = require("../../ai/provider-native");

// ── fetch harness ──────────────────────────────────────────────────────────
const realFetch = global.fetch;
let calls = [];

function mockFetch(responder) {
  calls = [];
  global.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return responder(String(url), init);
  };
}
function restoreFetch() {
  global.fetch = realFetch;
}
function jsonRes(obj, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => obj,
    headers: { get: () => null },
    body: null,
  };
}
function sseRes(chunks) {
  const enc = new TextEncoder();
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
            return { done: false, value: enc.encode(chunks[i++]) };
          },
          releaseLock() {},
        };
      },
    },
  };
}
function bodyOf(n) {
  return JSON.parse(calls[n].init.body);
}

const MSGS = [
  { role: "system", content: "SYS-A" },
  { role: "system", content: "SYS-B" },
  { role: "user", content: "hi" },
];
const TOOLS = [
  {
    type: "function",
    function: {
      name: "read_file",
      description: "read a file",
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: { path: { type: "string" } },
      },
    },
  },
];

// ════════════════════════════════════════════════════════════════════════════
// GEMINI
// ════════════════════════════════════════════════════════════════════════════

test("gemini: native generateContent body — systemInstruction own field, tools as functionDeclarations, registry maxOutput, capped thinking", async () => {
  mockFetch(() =>
    jsonRes({
      candidates: [{ content: { parts: [{ text: "hello" }] }, finishReason: "STOP" }],
      usageMetadata: {
        promptTokenCount: 10,
        candidatesTokenCount: 5,
        totalTokenCount: 15,
        cachedContentTokenCount: 8,
      },
    }),
  );
  const { data } = await native.callGemini("KEY", "gemini-2.5-flash", MSGS, TOOLS, 5000);

  const url = calls[0].url;
  assert.match(url, /generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-2\.5-flash:generateContent/);
  assert.match(url, /key=KEY/);
  assert.equal(calls[0].init.method, "POST");

  const body = bodyOf(0);
  // system prompt is its OWN field, never a flattened prefix (keeps prefix cache)
  assert.equal(body.systemInstruction.parts[0].text, "SYS-A\n\nSYS-B");
  assert.equal(body.contents.length, 1, "system messages must not be in contents");
  assert.equal(body.contents[0].role, "user");
  assert.equal(body.contents[0].parts[0].text, "hi");
  // tools in Gemini shape
  assert.equal(body.tools[0].functionDeclarations[0].name, "read_file");
  assert.equal(body.tools[0].functionDeclarations[0].parameters.additionalProperties, undefined);
  // registry maxOutput + tool-turn thinking cap
  assert.equal(body.generationConfig.maxOutputTokens, 65536);
  assert.equal(body.generationConfig.thinkingConfig.thinkingBudget, 512);

  // response normalised into OpenAI shape
  assert.equal(data.choices[0].message.role, "assistant");
  assert.equal(data.choices[0].message.content, "hello");
  assert.equal(data.choices[0].finish_reason, "stop");
  assert.equal(data.usage.prompt_tokens, 10);
  assert.equal(data.usage.completion_tokens, 5);
  assert.equal(data.usage.cached_tokens, 8, "Gemini implicit cache must surface as cached_tokens");
  restoreFetch();
});

test("gemini: functionCall → OpenAI tool_calls + finish_reason tool_calls (real tool loop)", async () => {
  mockFetch(() =>
    jsonRes({
      candidates: [
        {
          content: { parts: [{ functionCall: { name: "read_file", args: { path: "/x" } } }] },
          finishReason: "STOP",
        },
      ],
    }),
  );
  const { data } = await native.callGemini("K", "gemini-2.5-flash", MSGS, TOOLS, 5000);
  const msg = data.choices[0].message;
  assert.equal(data.choices[0].finish_reason, "tool_calls");
  assert.equal(msg.tool_calls.length, 1);
  assert.equal(msg.tool_calls[0].type, "function");
  assert.equal(msg.tool_calls[0].function.name, "read_file");
  assert.deepEqual(JSON.parse(msg.tool_calls[0].function.arguments), { path: "/x" });
  restoreFetch();
});

test("gemini: data-URI image becomes a REAL camelCase inlineData part", async () => {
  mockFetch(() => jsonRes({ candidates: [{ content: { parts: [{ text: "ok" }] } }] }));
  const msgs = [
    {
      role: "user",
      content: [
        { type: "text", text: "what is this" },
        { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
      ],
    },
  ];
  await native.callGemini("K", "gemini-2.5-flash", msgs, [], 5000);
  const parts = bodyOf(0).contents[0].parts;
  assert.equal(parts[0].text, "what is this");
  const img = parts[1];
  assert.ok(img.inlineData, "must use REST camelCase inlineData (snake_case is rejected/ignored)");
  assert.equal(img.inlineData.mimeType, "image/png");
  assert.equal(img.inlineData.data, "AAAA");
  assert.equal(img.inline_data, undefined, "snake_case key must not be used");
  assert.equal(img.mime_type, undefined, "snake_case key must not be used");
  restoreFetch();
});

test("gemini: round 2+ — role:tool result becomes functionResponse with recovered name", async () => {
  mockFetch(() => jsonRes({ candidates: [{ content: { parts: [{ text: "done" }] } }] }));
  const msgs = [
    { role: "user", content: "read it" },
    {
      role: "assistant",
      content: "",
      tool_calls: [{ id: "call_1", type: "function", function: { name: "read_file", arguments: '{"path":"/x"}' } }],
    },
    { role: "tool", tool_call_id: "call_1", content: '{"ok":true}' },
  ];
  await native.callGemini("K", "gemini-2.5-flash", msgs, TOOLS, 5000);
  const contents = bodyOf(0).contents;
  assert.equal(contents.length, 3);
  assert.equal(contents[1].role, "model");
  assert.equal(contents[1].parts[0].functionCall.name, "read_file");
  assert.deepEqual(contents[1].parts[0].functionCall.args, { path: "/x" });
  assert.equal(contents[2].role, "user");
  const fr = contents[2].parts[0].functionResponse;
  assert.equal(fr.name, "read_file", "tool result must carry the recovered function name");
  assert.deepEqual(fr.response.result, { ok: true });
  restoreFetch();
});

test("gemini: HTTP error surfaces as ok:false with the provider message", async () => {
  mockFetch(() => jsonRes({ error: { message: "API key not valid" } }, 400));
  const { response, data } = await native.callGemini("BAD", "gemini-2.5-flash", MSGS, [], 5000);
  assert.equal(response.ok, false);
  assert.equal(data.error.message, "API key not valid");
  restoreFetch();
});

test("gemini: SSE streaming — alt=sse endpoint, text accumulated, onChunk driven, cached usage surfaced", async () => {
  const chunks = [
    'data: {"candidates":[{"content":{"parts":[{"text":"Hel"}]}}]}\n\n',
    'data: {"candidates":[{"content":{"parts":[{"text":"lo"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":9,"candidatesTokenCount":2,"totalTokenCount":11,"cachedContentTokenCount":7}}\n\n',
  ];
  mockFetch(() => sseRes(chunks));
  const seen = [];
  const { data } = await native.callGemini("K", "gemini-2.5-flash", MSGS, TOOLS, 5000, {
    onStream: (t) => seen.push(t),
  });
  assert.match(calls[0].url, /:streamGenerateContent\?alt=sse&key=/);
  assert.deepEqual(seen, ["Hel", "lo"]);
  assert.equal(data.choices[0].message.content, "Hello");
  assert.equal(data.choices[0].message.stream_complete, undefined, "STOP seen → complete");
  assert.equal(data.usage.cached_tokens, 7);
  restoreFetch();
});

test("gemini: thinking config rules — tool turns only, registry-gated, pro gets bigger budget", () => {
  assert.equal(native.geminiThinkingConfig("gemini-2.5-flash", false), undefined, "no tools → no cap");
  assert.deepEqual(native.geminiThinkingConfig("gemini-2.5-flash", true), {
    thinkingConfig: { thinkingBudget: 512, includeThoughts: false },
  });
  assert.deepEqual(native.geminiThinkingConfig("gemini-2.5-pro", true), {
    thinkingConfig: { thinkingBudget: 1024, includeThoughts: false },
  });
  assert.equal(
    native.geminiThinkingConfig("totally-unknown-model", true),
    undefined,
    "unknown → registry has no reasoning flag",
  );
});

// ════════════════════════════════════════════════════════════════════════════
// COHERE
// ════════════════════════════════════════════════════════════════════════════

test("cohere: v2 /chat body — messages[] protocol, system preserved, flat tools, no v1 preamble blob", async () => {
  mockFetch(() =>
    jsonRes({
      message: { content: [{ type: "text", text: "ok" }] },
      usage: { tokens: { input_tokens: 7, output_tokens: 3 } },
      finish_reason: "COMPLETE",
    }),
  );
  const msgs = [
    { role: "system", content: "be brief" },
    { role: "user", content: "hi" },
    {
      role: "assistant",
      content: "",
      tool_calls: [{ id: "t1", type: "function", function: { name: "read_file", arguments: '{"path":"/x"}' } }],
    },
    { role: "tool", tool_call_id: "t1", content: '{"ok":true}' },
  ];
  const { data } = await native.callCohere("CK", "command-a-03-2025", msgs, TOOLS, 5000);

  assert.equal(calls[0].url, "https://api.cohere.com/v2/chat");
  assert.equal(calls[0].init.headers.Authorization, "Bearer CK");
  const body = bodyOf(0);
  assert.equal(body.model, "command-a-03-2025");
  assert.equal(body.stream, false);
  assert.equal(body.message, undefined, "v1 `message` field must be gone");
  assert.equal(body.preamble, undefined, "v1 `preamble` field must be gone");
  assert.equal(body.messages[0].role, "system");
  assert.equal(body.messages[0].content, "be brief");
  assert.equal(body.messages[1].role, "user");
  // assistant tool call turn
  const a = body.messages[2];
  assert.equal(a.role, "assistant");
  assert.equal(a.tool_calls[0].id, "t1");
  assert.equal(a.tool_calls[0].function.name, "read_file");
  // tool result turn
  assert.equal(body.messages[3].role, "tool");
  assert.equal(body.messages[3].tool_call_id, "t1");
  // tools are a FLAT array in v2 (not OpenAI's {type:function,function:{}} wrapper)
  assert.equal(body.tools[0].name, "read_file");
  assert.equal(body.tools[0].function, undefined);

  assert.equal(data.choices[0].message.content, "ok");
  assert.equal(data.usage.prompt_tokens, 7);
  assert.equal(data.usage.completion_tokens, 3);
  restoreFetch();
});

test("cohere: v2 tool_calls normalised into OpenAI tool_calls + finish_reason tool_calls", async () => {
  mockFetch(() =>
    jsonRes({
      message: {
        content: [],
        tool_calls: [{ id: "tc_9", function: { name: "read_file", arguments: '{"path":"/y"}' } }],
      },
      finish_reason: "TOOL_CALL",
    }),
  );
  const { data } = await native.callCohere("CK", "command-a-03-2025", [{ role: "user", content: "go" }], TOOLS, 5000);
  const msg = data.choices[0].message;
  assert.equal(data.choices[0].finish_reason, "tool_calls");
  assert.equal(msg.tool_calls[0].id, "tc_9");
  assert.equal(msg.tool_calls[0].function.name, "read_file");
  assert.deepEqual(JSON.parse(msg.tool_calls[0].function.arguments), { path: "/y" });
  restoreFetch();
});

test("cohere: SSE streaming — content-delta accumulates and honours stream:true", async () => {
  const chunks = [
    'data: {"type":"content-delta","delta":{"message":{"content":{"text":"Hi"}}}}\n\n',
    'data: {"type":"content-delta","delta":{"message":{"content":{"text":" there"}}}}\n\n',
    'data: {"type":"message-end","delta":{"finish_reason":"COMPLETE","usage":{"tokens":{"input_tokens":4,"output_tokens":2}}}}\n\n',
  ];
  mockFetch(() => sseRes(chunks));
  const seen = [];
  const { data } = await native.callCohere("CK", "command-a-03-2025", [{ role: "user", content: "go" }], TOOLS, 5000, {
    onStream: (t) => seen.push(t),
  });
  assert.equal(bodyOf(0).stream, true);
  assert.deepEqual(seen, ["Hi", " there"]);
  assert.equal(data.choices[0].message.content, "Hi there");
  restoreFetch();
});

test("cohere: HTTP error surfaces as ok:false", async () => {
  mockFetch(() => jsonRes({ message: "invalid api token" }, 401));
  const { response, data } = await native.callCohere(
    "BAD",
    "command-a-03-2025",
    [{ role: "user", content: "x" }],
    [],
    5000,
  );
  assert.equal(response.ok, false);
  assert.ok(data.error && data.error.message, "error must be normalised for the engine");
  restoreFetch();
});

// ════════════════════════════════════════════════════════════════════════════
// shared helpers
// ════════════════════════════════════════════════════════════════════════════

test("shared: toOpenAIShape maps finish reasons and flags transport cut", () => {
  assert.equal(native.toOpenAIShape("x", [], "STOP", null, true).choices[0].finish_reason, "stop");
  assert.equal(native.toOpenAIShape("x", [], "MAX_TOKENS", null, true).choices[0].finish_reason, "length");
  const cut = native.toOpenAIShape("x", [], null, null, false);
  assert.equal(cut.choices[0].message.stream_complete, false, "stream cut must be visible to the engine");
});

test("shared: cleanToolSchema strips Gemini-hostile keywords recursively", () => {
  const cleaned = native.cleanToolSchema({
    type: "object",
    $schema: "x",
    additionalProperties: false,
    properties: { a: { type: "string", additionalProperties: false } },
  });
  assert.equal(cleaned.$schema, undefined);
  assert.equal(cleaned.additionalProperties, undefined);
  assert.equal(cleaned.properties.a.additionalProperties, undefined);
  assert.equal(cleaned.properties.a.type, "string");
});

// ════════════════════════════════════════════════════════════════════════════
// W2 — Cohere v2 SSE tool-call + message-end wire fixes (m-579173a6)
// Real wire (docs.cohere.com/docs/streaming samples + AsyncAPI V2Chat*Event
// schemas): tool-call-start/delta carry delta.message.tool_calls as a SINGLE
// object; message-end carries delta.finish_reason (snake_case) and usage
// inside delta (tokens preferred, billed_units as billing fallback).
// ════════════════════════════════════════════════════════════════════════════

test("cohere[w2]: SSE tool-call events — single-object tool_calls, args accumulated, TOOL_CALL finish + usage captured", async () => {
  // Wire chunks built via JSON.stringify: arguments values are JSON strings
  // themselves, so hand-written escaping is a trap. This mirrors real wire.
  const chunk = (obj) => "data: " + JSON.stringify(obj) + "\n\n";
  const chunks = [
    chunk({
      type: "tool-call-start",
      index: 0,
      delta: {
        message: {
          tool_calls: {
            id: "get_weather_nsz5zm3w56q3",
            type: "function",
            function: { name: "get_weather", arguments: "" },
          },
        },
      },
    }),
    chunk({
      type: "tool-call-delta",
      index: 0,
      delta: { message: { tool_calls: { function: { arguments: '{"city":' } } } },
    }),
    chunk({
      type: "tool-call-delta",
      index: 0,
      delta: { message: { tool_calls: { function: { arguments: '"HK"}' } } } },
    }),
    chunk({
      type: "message-end",
      delta: { finish_reason: "TOOL_CALL", usage: { tokens: { input_tokens: 11, output_tokens: 5 } } },
    }),
  ];
  mockFetch(() => sseRes(chunks));
  const { data } = await native.callCohere(
    "CK",
    "command-a-03-2025",
    [{ role: "user", content: "weather?" }],
    TOOLS,
    5000,
    {
      onStream: () => {},
    },
  );
  const choice = data.choices[0];
  assert.equal(choice.finish_reason, "tool_calls", "TOOL_CALL enum must map to tool_calls for the engine loop");
  const tc = choice.message.tool_calls && choice.message.tool_calls[0];
  assert.ok(tc, "streamed tool call must survive the single-object wire shape");
  assert.equal(tc.id, "get_weather_nsz5zm3w56q3");
  assert.equal(tc.function.name, "get_weather");
  assert.deepEqual(JSON.parse(tc.function.arguments), { city: "HK" });
  assert.equal(data.usage.prompt_tokens, 11, "message-end usage inside delta must be captured");
  assert.equal(data.usage.completion_tokens, 5);
  restoreFetch();
});

test("cohere[w2]: SSE message-end — snake_case finish_reason, billed_units usage, MAX_TOKENS → length", async () => {
  const chunks = [
    'data: {"type":"content-delta","delta":{"message":{"content":{"text":"trunc"}}}}\n\n',
    'data: {"type":"message-end","delta":{"finish_reason":"MAX_TOKENS","usage":{"billed_units":{"input_tokens":9,"output_tokens":4}}}}\n\n',
  ];
  mockFetch(() => sseRes(chunks));
  const { data } = await native.callCohere("CK", "command-a-03-2025", [{ role: "user", content: "x" }], [], 5000, {
    onStream: () => {},
  });
  assert.equal(data.choices[0].finish_reason, "length", "MAX_TOKENS → length so the engine truncation guard fires");
  assert.equal(data.choices[0].message.content, "trunc");
  assert.equal(data.usage.prompt_tokens, 9, "billed_units fallback must also be read when tokens is absent");
  assert.equal(data.usage.total_tokens, 13);
  restoreFetch();
});
