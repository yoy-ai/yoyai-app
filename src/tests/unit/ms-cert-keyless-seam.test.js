/**
 * [MS-CERT 10.1.2.10 2026-10-27] THE SEAM TEST.
 *
 * Why this file exists — and why the two tests that already exist are not enough:
 *
 *   ms-cert-trial-relay.test.js        pins providers.js -> throws the right error
 *   ms-cert-provider-setup-response.test.js pins the card formatter -> renders it
 *
 * ...but BOTH use a hand-typed error string. Nothing joined them. If providers.js
 * ever reworded its throw even slightly, the card would silently stop appearing
 * and the Store reviewer would once again see the bare one-liner that got this
 * build rejected six times (23 Sep, 29 Sep, 16 Oct, 19 Oct, 22 Oct 2026). The
 * regression would be invisible: every existing test would still be green.
 *
 * So this test drives the REAL selectModel() with a REAL keyless config, catches
 * whatever it actually throws, and feeds that exact error into the formatter —
 * no synthetic constant anywhere. It is deliberately written against the app's
 * real modules, so the two halves can never drift apart unnoticed.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import providers from "../../runtime/sdk/providers.js";
import setupMod from "../../runtime/sdk/provider-setup-response.js";

const { selectModel } = providers;
const { buildProviderSetupResponse } = setupMod;

/** Run the real thing and give back the real error object. */
function realKeylessError(config) {
  try {
    selectModel(config, "hello");
  } catch (e) {
    return e;
  }
  throw new Error("expected selectModel() to throw for an unconfigured install");
}

describe("keyless install: real selectModel() error -> real setup card (no seam gap)", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
  });

  it("a completely unconfigured install produces a card, not a dead end", () => {
    const e = realKeylessError({ apiKeys: [], trialToken: null });
    expect(e.message).toMatch(/No AI provider configured/i);

    const card = buildProviderSetupResponse({ e, apiKeys: [] });

    // Not null = the reviewer never sees the raw error string.
    expect(card).not.toBeNull();
    expect(card.providerSetupRequired).toBe(true);
    // The destination named in the card must be the destination that exists.
    expect(card.content).toContain("Settings → API Keys");
    expect(card.content).toContain("first-run setup step, not a crash");
  });

  it("a half-saved key is explained, not mistaken for 'you never added a key'", () => {
    // The reviewer DID paste a key (this is the 22 Oct scenario), but its
    // provider name is unrecognised so providers.js skips it.
    const config = { apiKeys: [{ provider: "not-a-real-provider", key: "sk-live-looking" }] };
    const e = realKeylessError(config);

    const card = buildProviderSetupResponse({ e, apiKeys: config.apiKeys });

    expect(card).not.toBeNull();
    expect(card.providerSetupRequired).toBe(true);
    // providers.js supplies a diagnostic suffix; the card must carry it through
    // so the reviewer learns their key was rejected rather than "not added".
    expect(card.content).toMatch(/Why your last key was rejected/);
  });

  it("a working key is NOT hijacked into the setup card", () => {
    // Guard against over-reach: an install with a usable key must keep the
    // normal path. None of this card may leak into a configured install.
    const sel = selectModel(
      { apiKeys: [{ provider: "openai", key: "sk-test-not-called" }], trialToken: null },
      "hello",
    );
    expect(sel).toBeTruthy();
    expect(sel.provider).toBe("openai");

    const unrelated = buildProviderSetupResponse({
      e: new Error("429 rate limit exceeded"),
      apiKeys: [{ provider: "openai", key: "sk-test-not-called" }],
    });
    expect(unrelated).toBeNull();
  });
});
