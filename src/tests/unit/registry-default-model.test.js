// registry-default-model.test.js — [2026-12-24]
// Pins the behaviour-preserving rule for registry-driven runtime model defaults:
//   • a literal still listed in the registry is KEPT (no behaviour change)
//   • a literal the registry has removed (dead model) is HEALED to a live id
//   • the registry is the only truth — no date-stamped literal ever wins
// vitest `globals: true` — describe/it/expect come from the runner, not require()
const registryDefaults = require("../../ai/registry-default-model");
const registryLoader = require("../../ai/registry-loader");

describe("registry-default-model", () => {
  it("keeps a literal that is still alive in the registry", () => {
    const alive = registryDefaults.resolveLegacyDefault("anthropic", "claude-sonnet-4-6");
    expect(alive).toBe("claude-sonnet-4-6");
  });

  it("keeps the zai-coding clamp model while the registry still lists it", () => {
    expect(registryDefaults.resolveLegacyDefault("zai", "glm-5.3-flash")).toBe("glm-5.3-flash");
  });

  it("heals a dead literal instead of calling a removed model", () => {
    const dead = "claude-sonnet-4-20250514";
    const resolved = registryDefaults.resolveLegacyDefault("anthropic", dead);
    expect(resolved).not.toBe(dead);
    expect(resolved).toBeTruthy();
    // the healed id must be a real, chat-capable registry model of that provider
    expect(registryDefaults.modelExists(resolved)).toBe(true);
    const chat = registryLoader
      .getModelsByProvider("anthropic")
      .filter((m) => Array.isArray(m.categories) && m.categories.includes("chat"))
      .map((m) => m.modelId);
    expect(chat).toContain(resolved);
  });

  it("falls back to the provider default when no family successor exists", () => {
    const resolved = registryDefaults.resolveLegacyDefault("openai", "totally-made-up-model-9");
    expect(registryDefaults.modelExists(resolved)).toBe(true);
  });

  it("returns the literal when the registry cannot answer (offline safe)", () => {
    // unknown provider → no chat models → literal survives untouched
    expect(registryDefaults.resolveLegacyDefault("no-such-provider", "x-1")).toBe("x-1");
  });
});
