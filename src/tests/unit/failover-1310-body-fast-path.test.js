/**
 * failover-1310-body-fast-path.test.js
 *
 * ROW: ops:g6-backstop-dies-on-quota-dead-key
 * Owner under test: src/ai/failover.js — classifyError() + callWithFailover() catch path
 *
 * MEASURED BACKDROP (Charles, 2026-11-24, from this Mac, DeepSeek, max_tokens=8):
 *   ~2,040   prompt tokens -> 0.52s
 *   ~18,040  prompt tokens -> 1.01s
 *   ~54,040  prompt tokens -> 0.97s
 *   ~108,040 prompt tokens -> 1.15s   (all HTTP 200)
 * => context size and provider latency are RULED OUT. Any 95s stall is ours.
 *
 * DEFECT SHAPE (the one that actually bites in production):
 *   provider A answers HTTP 429 whose JSON body carries {"error":{"code":1310}}
 *   (GLM terminal quota) while the body's human message is OPAQUE
 *   ("429 status code (no body)" — the transport dropped the body text).
 *   engine.js throws this via providerError() from src/runtime/describe-error.js,
 *   which renders `message` from data.error.message and puts the HTTP status on
 *   `err.statusCode`. Two independent losses follow:
 *     - classifyError() tests QUOTA_TERMINAL_PATTERNS against the MESSAGE only.
 *       `"code":1310` is a STRUCTURED field, never stringified into the message,
 *       so the terminal-quota branch can never match this shape.
 *     - classifyError() reads `error.status`, but providerError() sets
 *       `statusCode`. The 429 therefore only matches by accident of the text
 *       "429" being inside the message.
 *   Net: the quota-dead key is classed RATE_LIMITED = "wait, retry the SAME key",
 *   which is the one thing a drained account can never pass. The turn burns its
 *   budget on a key that can never succeed instead of advancing to provider B.
 *
 * Assertions are on VALUES (booleans / measured ms), never on log text.
 * CI is not used as evidence.
 */
const { describe, it, expect } = globalThis;
const path = require("path");

const REPO = path.join(__dirname, "../../..");
const { UniversalFailover, classifyError, ERROR_CLASS } = require(path.join(REPO, "src/ai/failover.js"));
const { providerError } = require(path.join(REPO, "src/runtime/describe-error.js"));

/**
 * Build the EXACT error engine.js throws on a non-ok provider response:
 * body {"error":{"code":1310,"message":"429 status code (no body)"}}, status 429.
 * `code` is a NUMBER on purpose — that is how GLM emits it.
 */
function quotaDeadError({ status = 429, retryAfter = "3" } = {}) {
  const data = { error: { code: 1310, message: "429 status code (no body)" } };
  const err = providerError(data, { status, provider: "zai-coding", model: "glm-5.3-flash" });
  // Real transports carry response headers. Production GLM sends Retry-After
  // values in the tens of seconds (capped by MAX_SAME_KEY_WAIT_MS = 30s); a small
  // value here keeps the RED run fast without changing what is being proved.
  err.headers = retryAfter == null ? {} : { "retry-after": retryAfter };
  err.response = { status };
  return err;
}

function makeFailover() {
  // dataDir "" => _loadState() returns early; no on-disk cooldown bleed between tests.
  return new UniversalFailover({ dataDir: "" });
}

describe("1310-in-body must advance to the next provider without burning the budget", () => {
  it("classifies a 429 whose BODY carries code 1310 as NON_RETRYABLE_QUOTA, not RATE_LIMITED", () => {
    const err = quotaDeadError();
    // The structured body code is authoritative: this account is drained.
    expect(classifyError(err)).toBe(ERROR_CLASS.NON_RETRYABLE_QUOTA);
  });

  it("invokes provider B and succeeds in well under one second (no same-key retry, no 95s timer)", async () => {
    const fo = makeFailover();
    const invocations = [];
    const keys = [
      { provider: "zai-coding", key: "dead-key", model: "glm-5.3-flash", name: "A" },
      { provider: "deepseek", key: "good-key", model: "deepseek-chat", name: "B" },
    ];

    const t0 = Date.now();
    const result = await fo.callWithFailover(
      keys,
      [{ role: "user", content: "hi" }],
      { tools: [], timeout: 60000 }, // engine.js default => 95s G6 backstop budget
      async (keyEntry) => {
        invocations.push(keyEntry.name);
        if (keyEntry.name === "A") throw quotaDeadError();
        return { response: "from-B" };
      },
    );
    const elapsedMs = Date.now() - t0;

    // (1) the turn must SUCCEED on B — not die on the backstop
    expect(result.success, `turn failed: ${result.error}`).toBe(true);
    expect(result.provider).toBe("deepseek");
    expect(result.response).toBe("from-B");
    expect(invocations, `invocation order: ${invocations.join(",")}`).toContain("B");

    // (2) a quota-dead key must be attempted ONCE — no same-key retry loop
    expect(invocations.filter((n) => n === "A").length).toBe(1);

    // (3) no G6 backstop may have fired
    const timedOut = (result.failovers || []).filter((f) => /G6 backstop|ETIMEDOUT/i.test(f.error || ""));
    expect(timedOut.length).toBe(0);

    // (4) the whole cascade must be fast — this is the measurement that matters
    expect(elapsedMs, `cascade took ${elapsedMs}ms`).toBeLessThan(1000);
  });

  it("never honours a quota-dead key's Retry-After (waits are for RATE_LIMITED, not dead accounts)", async () => {
    const fo = makeFailover();
    const keys = [
      { provider: "zai-coding", key: "dead-key", model: "glm-5.3-flash", name: "A" },
      { provider: "deepseek", key: "good-key", model: "deepseek-chat", name: "B" },
    ];

    const t0 = Date.now();
    const result = await fo.callWithFailover(
      keys,
      [{ role: "user", content: "hi" }],
      { tools: [], timeout: 60000 },
      async (keyEntry) => {
        if (keyEntry.name === "A") throw quotaDeadError({ retryAfter: "30" });
        return { response: "from-B" };
      },
    );
    const elapsedMs = Date.now() - t0;

    expect(result.success).toBe(true);
    expect(result.provider).toBe("deepseek");
    expect(elapsedMs, `waited ${elapsedMs}ms on a dead key's Retry-After`).toBeLessThan(1000);
  });
});
