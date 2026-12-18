// [MS-CERT 10.1.2.10 2026-10-27] Guard: a human-typed provider id must not
// silently fall through selectModel() and surface as "No AI provider configured".
import { describe, it, expect } from "vitest";
import { COMPAT_PROVIDERS, normalizeProviderId } from "../../runtime/sdk/providers-data.js";
import { selectModel } from "../../runtime/sdk/providers.js";

describe("normalizeProviderId (MS-CERT 10.1.2.10)", () => {
  it("keeps canonical ids unchanged", () => {
    expect(normalizeProviderId("openai")).toBe("openai");
    expect(normalizeProviderId("anthropic")).toBe("anthropic");
    expect(normalizeProviderId("zai")).toBe("zai");
    expect(normalizeProviderId("groq")).toBe("groq");
  });

  it("canonicalises the realistic typo/casing variants", () => {
    expect(normalizeProviderId("Z.AI")).toBe("zai");
    expect(normalizeProviderId("z-ai")).toBe("zai");
    expect(normalizeProviderId("  OpenRouter  ")).toBe("openrouter");
    expect(normalizeProviderId("open_router")).toBe("openrouter");
    expect(normalizeProviderId("gemini")).toBe("google");
    expect(normalizeProviderId("LM-Studio")).toBe("lmstudio");
    expect(normalizeProviderId("llama.cpp")).toBe("llamacpp");
  });

  it("never invents a provider: unknown ids pass through, junk becomes empty", () => {
    expect(normalizeProviderId("totally-made-up")).toBe("totally-made-up");
    expect(normalizeProviderId("")).toBe("");
    expect(normalizeProviderId("   ")).toBe("");
    expect(normalizeProviderId(null)).toBe("");
    expect(normalizeProviderId(undefined)).toBe("");
    expect(normalizeProviderId(42)).toBe("");
  });

  it("every canonical result actually exists in the registry", () => {
    for (const raw of ["Z.AI", "OpenRouter", "gemini", "LM-Studio", "llama.cpp", "groq"]) {
      const id = normalizeProviderId(raw);
      const known = id === "anthropic" || id === "openai" || id === "google" || !!COMPAT_PROVIDERS[id];
      expect(known, `${raw} -> ${id} not resolvable`).toBe(true);
    }
  });
});

describe("selectModel with a non-canonical saved key (the Store-review scenario)", () => {
  it('routes a key saved as "Z.AI" instead of throwing No AI provider configured', () => {
    const config = {
      apiKeys: [{ provider: "Z.AI", key: "sk-test-not-real", model: "glm-4.6" }],
    };
    let picked;
    try {
      picked = selectModel(config, "hello");
    } catch (e) {
      throw new Error(`selectModel threw: ${e.message}`);
    }
    expect(picked).toBeTruthy();
    expect(picked.provider).toBe("zai");
    // self-heal: the in-memory entry is corrected so the rest of the chain agrees
    expect(config.apiKeys[0].provider).toBe("zai");
  });

  it("still throws the documented message when there is genuinely no key", () => {
    expect(() => selectModel({ apiKeys: [] }, "hello")).toThrow(/No AI provider configured/);
  });
});
