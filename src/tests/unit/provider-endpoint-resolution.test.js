"use strict";
/**
 * The bug: pasting a VALID Z.AI GLM key showed
 *   "❌ Incorrect API key provided: 99b58d13…wZwt. You can find your API key at https://platform.openai.com/…"
 * because an unknown provider silently resolved to the OpenAI endpoint and the probe used a MiniMax model id.
 *
 * These tests pin the two halves of the fix, and the general rule Boss asked for ("check whether this affects all
 * providers"): every provider the app offers must resolve to its OWN endpoint and its OWN probe model, and an unknown
 * provider must refuse rather than send the key to somebody else.
 */
const { resolveChatEndpoint, validationModelFor, normalizeProvider } = require("../../ai/provider-endpoint");

describe("provider endpoint resolution — a key is never sent to the wrong host", () => {
  test("zai-coding resolves to the z.ai coding endpoint, not OpenAI", () => {
    const url = resolveChatEndpoint("zai-coding");
    expect(url).toContain("api.z.ai");
    expect(url).not.toContain("openai");
  });

  test("zhipu (the auto-detected GLM provider) resolves to z.ai too", () => {
    const url = resolveChatEndpoint("zhipu");
    expect(url).toContain("api.z.ai");
    expect(url).not.toContain("openai");
  });

  test("an unknown provider throws instead of defaulting to OpenAI", () => {
    expect(() => resolveChatEndpoint("some-new-provider")).toThrow(/unknown provider/i);
    // and the error must never be a URL the key could be posted to
    try {
      resolveChatEndpoint("some-new-provider");
    } catch (e) {
      expect(String(e.message)).not.toContain("api.openai.com/v1/chat/completions");
    }
  });

  test("every provider the UI offers has a real endpoint", () => {
    const offered = [
      "openai",
      "anthropic",
      "google",
      "x-ai",
      "groq",
      "deepseek",
      "openrouter",
      "mistral",
      "cohere",
      "minimax",
      "zai-coding",
      "zhipu",
      "qwen",
      "stepfun",
    ];
    for (const p of offered) {
      const url = resolveChatEndpoint(p);
      expect(url).toMatch(/^https?:\/\//);
      if (p !== "openai") expect(url).not.toContain("api.openai.com");
    }
  });

  test("probe models are provider-correct (a GLM key is probed with a GLM model)", () => {
    expect(validationModelFor("zai-coding")).toMatch(/glm/i);
    expect(validationModelFor("zhipu")).toMatch(/glm/i);
    expect(validationModelFor("deepseek")).toMatch(/deepseek/i);
    expect(validationModelFor("totally-unknown")).toBeNull();
  });

  test("provider labels are normalised (spaces / underscores / case)", () => {
    expect(normalizeProvider("Z.AI Coding Plan")).toBe("z.ai-coding-plan");
    expect(normalizeProvider("zai_coding")).toBe("zai-coding");
  });
});
