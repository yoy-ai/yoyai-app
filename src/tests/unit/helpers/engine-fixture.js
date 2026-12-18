// engine-fixture.js — SINGLE OWNER for the AIEngine test fixture + SSE fake.
//
// [DEBT dup-owner, beat 2026-11-18] `makeEngine` was hand-spelled near
// byte-identically in 17 src/tests files and `sseResponse` in 5; seventeen
// copies of one wiring contract means a fixture that needs a new knob (e.g.
// onStream) silently diverges from the other sixteen. Bodies are preserved
// EXACTLY as the copies had them — this is an extraction, not a redesign.
// onStream is optional and only included when passed, so no-arg callers get
// the identical key set the no-arg copies always had.
const { AIEngine: Engine } = require("../../../ai/engine");

// [DEBT dup-owner, beat 2026-11-19] STATIC_PROMPT + TOOLS were hand-copied
// byte-identically across the w5* wire tests (7 copies each); one fixture
// tweak would silently diverge the other six. Bodies preserved verbatim —
// extraction, not redesign.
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

const enc = new TextEncoder();

function makeEngine(onStream) {
  return new Engine({
    dataDir: "",
    securityConfig: { lockedMode: false },
    ...(onStream ? { onStream } : {}),
    toolExecutor: {
      execute: async () => ({ ok: true, result: "stub" }),
      getToolDefinitions: () => [],
    },
  });
}

// Fake fetch Response over an SSE chunk array — same shape the 5 copies had.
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
            return { done: false, value: enc.encode(chunks[i++]) };
          },
          releaseLock() {},
        };
      },
    },
  };
}

module.exports = { makeEngine, sseResponse, STATIC_PROMPT, TOOLS };
