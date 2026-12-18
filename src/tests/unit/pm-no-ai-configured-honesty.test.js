// pm-no-ai-configured-honesty.test.js — 2026-12-13 launch fix (the message must be TRUE).
//
// WHY (A4 files:read-img-pdf-audio, ledger row 05:0x)
// ---------------------------------------------------
// With 6 API keys genuinely configured (_seed/system/config.json: zai-coding x4,
// deepseek, openai — every entry non-empty), a "+ read-jpg" turn replied:
//
//   "⚠️ No AI configured. Add an API key in Settings → API Keys to get started."
//
// The user HAD added keys. ensureNoAiMessage picked that sentence from ONE fact —
// whether this relay instance happens to carry a yar/_agent handle:
//
//   const _hadError = runtimeResult === null && (this.yar || this._agent);
//
// No handle => "No AI configured", regardless of this.config.apiKeys. So a
// perfectly configured install is told to go add a key it already added. That
// is false, it points at a lever the user already pulled, and on launch day the
// only conclusion available to the user is "this product is broken".
//
// POLICY (launch 2026-12-13, Boss directive — user-facing-failure.js)
// -------------------------------------------------------------------
// The reply states the OUTCOME, never the diagnosis, never "⚠️". A guided setup
// sentence is only honest when nothing is configured at all — so it survives for
// the genuinely-keyless case and is replaced by the calm outcome line otherwise.
//
// SEAM UNDER TEST: the EPILOGUE of no-ai-message.js, which lives OUTSIDE the
// [BATCH4-CORE-START .. BATCH4-CORE-END] range r63 G1/G2 pin byte-exactly.
// Core bytes are untouched, so no lineage replay is needed.
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);
const STEPS = resolve(import.meta.dirname, "../../chatroom/relay-pm-fallback-steps");
const CHATROOM = resolve(import.meta.dirname, "../../chatroom");

const { ensureNoAiMessage } = require(resolve(STEPS, "no-ai-message.js"));
const { RETRY } = require(resolve(CHATROOM, "../runtime/sdk/user-facing-failure"));

/** Mirrors the real shape: 6 entries, each carrying a non-empty `key`. */
const CONFIGURED = {
  apiKeys: [
    { key: "k".repeat(92), provider: "zai-coding", model: "glm-5.3-flash" },
    { key: "k".repeat(68), provider: "deepseek", model: "deepseek-flash" },
    { key: "k".repeat(240), provider: "openai", model: "gpt-5.6-luna" },
  ],
};

const GUIDED = /No AI configured/;

describe("no-AI-configured honesty — a configured install is never told to configure", () => {
  it("keys configured + no yar/_agent handle -> NEVER claims 'No AI configured'", () => {
    // The exact production shape that produced the false message: the turn
    // produced nothing and this relay has no handle, but keys DO exist.
    const self = { config: CONFIGURED };
    const r = ensureNoAiMessage.call(self, null);

    expect(r.response).not.toMatch(GUIDED);
    expect(r.response).not.toMatch(/Add an API key/i);
    expect(r.response).not.toMatch(/⚠️/); // launch policy: no alarm framing
  });

  it("keys configured -> the calm outcome line, not a diagnosis", () => {
    const r = ensureNoAiMessage.call({ config: CONFIGURED }, null);

    expect(r.response).toBe(RETRY);
    expect(r.response.trim().length).toBeGreaterThan(10);
    // never names the cause
    expect(r.response).not.toMatch(
      /temporary API issue|provider stopped responding|both the primary|both paths failed|rate limit/i,
    );
  });

  it("keys configured -> the miss flag is still consumed so the next turn starts clean", () => {
    const self = { config: CONFIGURED, _pmFallbackMissed: true };
    ensureNoAiMessage.call(self, null);
    expect(self._pmFallbackMissed).toBe(false);
  });

  it("NOTHING configured -> the actionable guided sentence is kept (honest + useful)", () => {
    const r = ensureNoAiMessage.call({ config: { apiKeys: [] } }, null);

    expect(r.response).toMatch(GUIDED);
    expect(r.response).toMatch(/Settings/);
  });

  it("a config-less instance keeps the guided sentence (no false 'configured')", () => {
    const r = ensureNoAiMessage.call({}, null);

    expect(r.response).toMatch(GUIDED);
  });

  it("a placeholder row with an empty key is NOT 'configured'", () => {
    // api-keys.js/api-keys-mgmt.js treat `k.key` as the configured signal; a row
    // the user added but never filled must not suppress the guided sentence.
    const r = ensureNoAiMessage.call({ config: { apiKeys: [{ key: "", provider: "openai" }] } }, null);

    expect(r.response).toMatch(GUIDED);
  });

  it("the error path is untouched: handle present + null result -> outcome line", () => {
    const self = { config: CONFIGURED, yar: {}, _pmFallbackMissed: true };
    const r = ensureNoAiMessage.call(self, null);

    expect(r.provider).toBe("error");
    expect(r.response).toBe(RETRY);
  });
});
