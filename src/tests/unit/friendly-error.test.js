/**
 * friendlyError — quiet outcome lines (launch policy 2026-12-13, Boss directive).
 *
 * The user sees the OUTCOME, never the diagnosis. Every provider-error branch
 * now renders one of the user-facing-failure.js lines instead of its own
 * "Error: ⚠️ …" text. Classification still decides WHICH line; the raw cause
 * goes to the log, never to the chat bubble.
 *
 * Style: Node assert + vitest globals (describe/it) — matches existing tests.
 */
const assert = require("assert");
const { friendlyError } = require("../../runtime/sdk/agent.js");
const U = require("../../runtime/sdk/user-facing-failure");

describe("friendlyError — quiet outcome lines, never the diagnosis", () => {
  it("network/timeout errors render the retry outcome", () => {
    const out = friendlyError("fetch failed: ECONNREFUSED 127.0.0.1:443");
    assert.strictEqual(out, U.RETRY);
    assert.strictEqual(U.leaksDiagnostic(out), false);
  });

  it("failed-after-attempts (connection wording) renders a quiet outcome, no raw text", () => {
    const out = friendlyError("Failed after 4 attempts. Last error: Cannot connect to API:");
    assert.ok(out === U.RETRY || out === U.INCOMPLETE);
    assert.strictEqual(U.leaksDiagnostic(out), false);
    assert.ok(!out.includes("attempts"));
    assert.ok(!out.includes("Cannot connect"));
  });

  it("failed-after-attempts for other causes never echoes the raw last line", () => {
    const out = friendlyError("Failed after 3 attempts. Last error: upstream returned malformed payload");
    assert.ok(out === U.RETRY || out === U.INCOMPLETE);
    assert.ok(!out.includes("malformed payload"));
    assert.strictEqual(U.leaksDiagnostic(out), false);
  });

  it("auth errors render the key-rejected outcome", () => {
    assert.strictEqual(friendlyError("401 invalid api key"), U.AUTH);
  });

  it("model-not-found renders the model-unavailable outcome", () => {
    assert.strictEqual(friendlyError("404 model not found"), U.CONFIG);
  });

  it("context-length errors render a quiet outcome, no diagnosis", () => {
    const out = friendlyError("maximum context length exceeded");
    // [2026-12-24 re-anchor] CONTEXT got its own class → TOO_LONG (was INCOMPLETE).
    assert.strictEqual(out, U.TOO_LONG);
    assert.strictEqual(U.leaksDiagnostic(out), false);
  });
});
