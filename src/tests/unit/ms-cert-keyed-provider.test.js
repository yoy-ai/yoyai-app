/**
 * MS Store cert — policy 10.1.2.10 "Functionality" regression guard
 * (created 2026-10-27, autonomous loop cycle).
 *
 * Reviewer complaint (6 rejections): "after adding an API key the app still shows
 * 'No AI provider configured'". Live investigation found the keyless install only
 * has the free-trial relay, and that relay host (trial.yoyai.io) no longer resolves.
 *
 * These tests pin down what is ACTUALLY true, so the claim can never drift again:
 *   - with a real key configured, selectModel() returns a usable model (4 providers)
 *   - with NO key and NO trial token, it throws the documented error
 *   - an expired trial token does NOT silently route somewhere broken
 *   - an empty-string key is treated as "no key" (documented dead-end, not a crash loop)
 */
const { describe, it, expect } = global;
const path = require("path");

const { selectModel } = require(path.join(__dirname, "../../runtime/sdk/providers.js"));

const KEYED_CASES = [
  ["openai", "sk-test-not-a-real-key", "gpt-4o-mini"],
  ["anthropic", "sk-ant-not-a-real-key", "claude-sonnet-4-6"],
  ["google", "AIza-not-a-real-key", "gemini-2.5-flash"],
  ["deepseek", "sk-not-a-real-key", "deepseek-chat"],
];

describe("MS cert 10.1.2.10 — a configured API key yields a usable provider", () => {
  for (const [provider, key, model] of KEYED_CASES) {
    it(`routes to ${provider} when only that key is configured`, () => {
      const cfg = { apiKeys: [{ provider, key, model }] };
      const sel = selectModel(cfg, "hello");
      expect(sel).toBeTruthy();
      expect(sel.provider).toBe(provider);
      expect(typeof sel.modelName).toBe("string");
      expect(sel.modelName.length).toBeGreaterThan(0);
      expect(sel.model).toBeTruthy();
    });
  }

  it("does not require an explicit model on the entry (falls back to provider default)", () => {
    const sel = selectModel({ apiKeys: [{ provider: "openai", key: "sk-test-not-a-real-key" }] }, "hello");
    expect(sel.provider).toBe("openai");
    expect(sel.modelName.length).toBeGreaterThan(0);
  });

  it("honours an entry restricted to chat purposes", () => {
    const cfg = { apiKeys: [{ provider: "openai", key: "sk-test-x", model: "gpt-4o-mini", useFor: ["chat"] }] };
    expect(selectModel(cfg, "hello").provider).toBe("openai");
  });
});

describe("MS cert 10.1.2.10 — keyless install behaviour is explicit, never silent", () => {
  it("throws the documented onboarding error when nothing is configured", () => {
    expect(() => selectModel({ apiKeys: [] }, "hello")).toThrow(/No AI provider configured/);
  });

  it('treats an empty-string key as "no key" (does not pretend to work)', () => {
    const cfg = { apiKeys: [{ provider: "openai", key: "", model: "gpt-4o-mini" }] };
    expect(() => selectModel(cfg, "hello")).toThrow(/No AI provider configured/);
  });

  it("does not route to the dead trial relay when the token has expired", () => {
    const cfg = { apiKeys: [], trialToken: { token: "expired-token", expiresAt: Date.now() - 60_000 } };
    expect(() => selectModel(cfg, "hello")).toThrow(/No AI provider configured/);
  });

  it("skips an entry whose useFor excludes chat", () => {
    const cfg = { apiKeys: [{ provider: "openai", key: "sk-test-x", model: "gpt-4o-mini", useFor: ["image"] }] };
    expect(() => selectModel(cfg, "hello")).toThrow(/No AI provider configured/);
  });
});
