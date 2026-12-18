/**
 * ROW 256 [A6/BOOT-OFFLINE-TOTAL-SILENCE] - boot-offline must end in an honest
 * message that NAMES the connection failure IN ITS GUIDANCE, not just by
 * echoing the raw error string.
 *
 * WHAT HAPPENED (observed run 05:53-05:57, ts 1795200803157)
 * ---------------------------------------------------------
 * Config pointed at an unreachable provider BEFORE launch. App restarted cold.
 * User sent one message. 3.5 minutes later: history total=40 with the user
 * message as the LAST entry - no assistant reply, no error bubble, no
 * auto-switch banner. Main log carried ZERO ECONNREFUSED lines.
 *
 * Runtime-offline at least surfaces an auto-switch banner + terminal error.
 * Boot-offline surfaced NOTHING. That violates FIX-DOCTRINE rule 5: a
 * user-facing failure path must end in an honest message; silence is a defect.
 *
 * ROOT CAUSE (recorded in the backlog row)
 * ----------------------------------------
 * On boot the request pipeline dies before any renderer-visible state exists
 * (no assistant placeholder, no cascade entry), so the turn is
 * indistinguishable from a message that was never sent. The runtime-offline
 * terminal handler is never reached because it only exists after a stream is
 * opened.
 *
 * WHAT THIS PINS
 * --------------
 * The only terminal text a boot-offline turn can produce is the
 * all-keys-exhausted summary (selectModel throws "No AI provider configured"
 * once the cascade has failed every key). On main that summary interpolates the
 * raw cascade error ("Last error: connect ECONNREFUSED ...") but then hands the
 * user UNCONDITIONAL guidance:
 *
 *     "Likely causes: quota exhausted (resets at midnight) or an invalid key."
 *
 * So the one message a boot-offline user can see names the wrong cause and
 * points them at the wrong fix (Settings -> API Keys) when the real problem is
 * that the endpoint could not be reached at all. G1 pins the guidance block.
 * G1 FAILS on main: src/runtime/sdk/all-keys-exhausted-response.js line 35 has
 * no connection branch.
 */
import { describe, test, expect } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { buildAllKeysExhaustedResponse } = require("../../runtime/sdk/all-keys-exhausted-response.js");

// The exact shape a boot-offline turn produces: every key was tried, the
// cascade could not reach the endpoint, selectModel then throws the generic
// "No AI provider configured" while the real cause rides on _lastCascadeError.
const bootOfflineError = () => {
  const e = new Error("No AI provider configured");
  e._lastCascadeError = "connect ECONNREFUSED 127.0.0.1:9";
  return e;
};

const keys = [
  { provider: "openai", key: "sk-test-1" },
  { provider: "zai", key: "sk-test-2" },
];

// Everything AFTER the raw error echo - i.e. the advice the user actually acts on.
const guidanceOf = (content) => {
  const m = String(content).split(/Last error:[^\n]*\n?/);
  return m.length > 1 ? m.slice(1).join("Last error:") : String(content);
};

const CONNECTION_RE = /connection|unreachable|could not be reached|network|refused/i;

describe("row256: boot-offline honest closure", () => {
  test("G1: guidance NAMES the connection failure (fails on main)", () => {
    const resp = buildAllKeysExhaustedResponse({
      e: bootOfflineError(),
      provider: "openai",
      modelName: "gpt-4o",
      toolsUsed: [],
      thinkText: "",
      apiKeys: keys,
    });
    expect(resp).not.toBeNull();
    const guidance = guidanceOf(resp.content);
    expect(guidance).toMatch(CONNECTION_RE);
    // the misattribution that makes the message dishonest
    expect(guidance).not.toMatch(/quota exhausted/i);
  });

  test("G2: never silent - the terminal text exists and is substantive", () => {
    const resp = buildAllKeysExhaustedResponse({
      e: bootOfflineError(),
      provider: "openai",
      modelName: "gpt-4o",
      toolsUsed: [],
      thinkText: "",
      apiKeys: keys,
    });
    expect(resp).not.toBeNull();
    expect(typeof resp.content).toBe("string");
    expect(resp.content.trim().length).toBeGreaterThan(80);
    // carrier contract unchanged: the renderer needs these to draw the bubble
    expect(resp.allKeysExhausted).toBe(true);
    expect(resp.attachments).toEqual([]);
    expect(resp.provider).toBe("openai");
    expect(resp.model).toBe("gpt-4o");
  });

  test("G3: the real boot-offline cause survives into 'Last error'", () => {
    const resp = buildAllKeysExhaustedResponse({
      e: bootOfflineError(),
      provider: "openai",
      modelName: "gpt-4o",
      toolsUsed: [],
      thinkText: "",
      apiKeys: keys,
    });
    expect(resp.content).toContain("ECONNREFUSED");
  });

  test("G4: a quota failure still reads as quota (no over-correction)", () => {
    const e = new Error("No AI provider configured");
    e._lastCascadeError = "429 insufficient_quota: you exceeded your current quota";
    const resp = buildAllKeysExhaustedResponse({
      e,
      provider: "openai",
      modelName: "gpt-4o",
      toolsUsed: [],
      thinkText: "",
      apiKeys: keys,
    });
    expect(resp).not.toBeNull();
    expect(guidanceOf(resp.content)).toMatch(/quota/i);
  });

  test("G5: no keys at all still returns null (existing contract untouched)", () => {
    const resp = buildAllKeysExhaustedResponse({
      e: bootOfflineError(),
      provider: "openai",
      modelName: "gpt-4o",
      toolsUsed: [],
      thinkText: "",
      apiKeys: [],
    });
    expect(resp).toBeNull();
  });
});
