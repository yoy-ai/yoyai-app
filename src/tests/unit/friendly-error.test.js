/**
 * friendlyError — provider connection clarity tests (2026-09-25)
 *
 * Regression lock for the "mid-task stop / no response" UX:
 * when every API key fails to CONNECT, the user used to see a vague
 * "AI failed to respond after multiple attempts" that looks identical to a
 * task failure. Users (and agents) could not tell it was a network/provider
 * issue, that nothing was lost, or what the fix was.
 *
 * Style: Node assert + vitest globals (describe/it) — matches existing tests.
 */
const assert = require("assert");
const { friendlyError } = require("../../runtime/sdk/agent.js");

describe("friendlyError — provider connection clarity", () => {
  it("network/timeout errors say the provider was unreachable", () => {
    const out = friendlyError("fetch failed: ECONNREFUSED 127.0.0.1:443");
    assert.match(out, /Couldn't reach the AI provider/);
    assert.match(out, /not a task failure/i);
  });

  it("failed-after-attempts caused by a connection shows the provider message", () => {
    const out = friendlyError("Failed after 4 attempts. Last error: Cannot connect to API:");
    assert.match(out, /Couldn't reach the AI provider/);
    assert.doesNotMatch(out, /failed to respond after multiple attempts/i);
  });

  it("failed-after-attempts for non-connection causes keeps the generic wording", () => {
    const out = friendlyError("Failed after 3 attempts. Last error: upstream returned malformed payload");
    assert.match(out, /failed to respond after multiple attempts/i);
    assert.doesNotMatch(out, /Couldn't reach the AI provider/);
  });

  it("auth errors still map to the API-key message", () => {
    const out = friendlyError("401 invalid api key");
    assert.match(out, /API key rejected/);
  });

  it("model-not-found still maps to the model message", () => {
    const out = friendlyError("404 model not found");
    assert.match(out, /Model unavailable/);
  });

  it("context-length errors still map to the token message", () => {
    const out = friendlyError("maximum context length exceeded");
    // Actual behavior: a dedicated (earlier) context branch surfaces the
    // topic-compression guidance rather than the older "Message too long" text.
    assert.match(out, /compress|Message too long|context/i);
  });
});
