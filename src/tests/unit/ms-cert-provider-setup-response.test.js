// [MS-CERT 10.1.2.10 2026-10-27] Guard: a keyless install must never render a
// dead-end one-liner. Store reviewers saw exactly that ("No AI provider configured")
// and rejected the build 6 times. The setup card must name the destination tab.
import { describe, it, expect } from "vitest";
import mod from "../../runtime/sdk/provider-setup-response.js";

const { buildProviderSetupResponse, countUsableKeys, NO_PROVIDER_RE } = mod;

const KEYLESS_ERR = new Error(
  "No AI provider configured. Add an API key in Settings → API Keys to get started.",
);

describe("buildProviderSetupResponse (MS-CERT 10.1.2.10 keyless path)", () => {
  it("turns the raw keyless error into an actionable setup card", () => {
    const r = buildProviderSetupResponse({ e: KEYLESS_ERR, apiKeys: [] });
    expect(r).not.toBeNull();
    expect(r.providerSetupRequired).toBe(true);
    expect(r.setupAction).toBe("open-api-keys");
    // The reviewer must be told WHERE to go, in-product.
    expect(r.content).toContain("Settings → API Keys");
    // ...and that this is expected first-run behaviour, not a crash.
    expect(r.content).toMatch(/first-run setup step/i);
    // Must advertise the providers a tester can actually get a key for.
    expect(r.content).toContain("OpenAI");
    expect(r.content).toContain("Gemini");
    expect(r.content).toContain("Test");
    expect(r.attachments).toEqual([]);
  });

  it("treats a missing / blank-key array as keyless", () => {
    for (const apiKeys of [undefined, null, [], [{ key: "" }, { key: "   " }], [{}]]) {
      expect(countUsableKeys(apiKeys)).toBe(0);
      const r = buildProviderSetupResponse({ e: KEYLESS_ERR, apiKeys });
      expect(r, `expected setup card for apiKeys=${JSON.stringify(apiKeys)}`).not.toBeNull();
    }
  });

  it("stays out of the way when keys exist (all-keys-exhausted owns that case)", () => {
    const r = buildProviderSetupResponse({ e: KEYLESS_ERR, apiKeys: [{ provider: "openai", key: "sk-x" }] });
    expect(r).toBeNull();
  });

  it("ignores unrelated errors", () => {
    expect(buildProviderSetupResponse({ e: new Error("429 rate limit exceeded"), apiKeys: [] })).toBeNull();
    expect(buildProviderSetupResponse({ e: undefined, apiKeys: [] })).toBeNull();
  });

  it("surfaces the diagnostic reason when a key was saved but unusable", () => {
    const e = new Error(
      "No AI provider configured — 1 saved key(s) could not be used: entry 1: provider \"totally-made-up\" is unknown. Fix it in Settings → API Keys, or add a different key.",
    );
    const r = buildProviderSetupResponse({ e, apiKeys: [{ provider: "totally-made-up", key: "" }] });
    expect(r).not.toBeNull();
    expect(r.content).toMatch(/Why your last key was rejected/i);
    expect(r.content).toContain("totally-made-up");
  });

  it("keeps matching the upstream string cascade-failover regex-depends on", () => {
    expect(NO_PROVIDER_RE.test("No AI provider configured. Add an API key in Settings → API Keys")).toBe(true);
    expect(NO_PROVIDER_RE.test("No AI provider configured — 2 saved key(s) could not be used")).toBe(true);
    expect(NO_PROVIDER_RE.test("AI quota exceeded")).toBe(false);
  });
});
