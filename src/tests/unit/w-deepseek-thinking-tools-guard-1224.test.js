"use strict";
/**
 * w-deepseek-thinking-tools-guard-1224 — [2026-12-24 ROOT FIX]
 *
 * Live evidence (Brian main.log Dec 23 14:37, model=deepseek-flash):
 *   Stream error: The `reasoning_content` in the thinking mode must be passed back
 *   to the API. (request_id 0c7ba893-…)   → INTERNAL → "I stopped part-way…"
 *
 * DeepSeek V4 thinking mode REQUIRES every prior assistant message's
 * reasoning_content replayed once the request carries tools. The AI SDK lane's
 * openai-compatible provider does not parse `reasoning_content`, so nothing can
 * be replayed — a thinking request with tools is a guaranteed 400 on the 2nd
 * tool step. Until replay exists, the compat thinking fetch must NOT enable
 * thinking when the body carries tools.
 */
const fs = require("fs");
const path = require("path");
const SRC = fs.readFileSync(path.join(__dirname, "..", "..", "..", "src/runtime/sdk/providers.js"), "utf8");

// The predicate lives inside providers.js (not exported — r48 pins that file's export
// contract to 12 keys). Evaluate it from source: it is a pure one-liner.
function loadShouldSkip() {
  const m = SRC.match(/function shouldSkipCompatThinking\(providerType, body\) \{\s*return ([^;]+);/);
  expect(m).toBeTruthy();
  return new Function("providerType", "body", "return " + m[1] + ";");
}

const shouldSkip = loadShouldSkip();

describe("DeepSeek thinking + tools guard", () => {
  it("skips thinking for deepseek_thinking when tools are present", () => {
    expect(shouldSkip("deepseek_thinking", { tools: [{ type: "function" }] })).toBe(true);
    expect(shouldSkip("deepseek_thinking", { tools: [{}, {}] })).toBe(true);
  });

  it("keeps thinking for deepseek_thinking without tools (plain chat)", () => {
    expect(shouldSkip("deepseek_thinking", { tools: [] })).toBe(false);
    expect(shouldSkip("deepseek_thinking", { messages: [] })).toBe(false);
    expect(shouldSkip("deepseek_thinking", null)).toBe(false);
  });

  it("other providers are untouched (zai/qwen/groq keep their injection)", () => {
    expect(shouldSkip("zai_thinking", { tools: [{}] })).toBe(false);
    expect(shouldSkip("qwen_thinking", { tools: [{}] })).toBe(false);
    expect(shouldSkip("reasoning_effort", { tools: [{}] })).toBe(false);
  });

  it("the fetch wrapper consults the guard before shaping", () => {
    const guardAt = SRC.indexOf("if (shouldSkipCompatThinking(providerType, body))");
    const shapeAt = SRC.indexOf("shape(body, depth)");
    expect(guardAt).toBeGreaterThan(0);
    expect(shapeAt).toBeGreaterThan(guardAt);
  });
});
