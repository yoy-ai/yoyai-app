/**
 * failover-1310-real-envelope-fast-path.test.js
 *
 * WHY THIS EXISTS (2026-11-24 P0, measured continuation of #4578/#4582):
 *
 * `failover-429-1310-body-advances.test.js` already pins the CLASSIFIER and the
 * CASCADE, but it builds the failing error by hand:
 *
 *     err.response = { status: 429, data: { error: { code: "1310" } } };
 *
 * That shape is authored by the TEST. The live wire never produces it. On the
 * real path the body is attached one level differently:
 *
 *     src/ai/engine.js:322   if (!response.ok) throw providerError(data, {status, provider, model});
 *     src/runtime/describe-error.js:96   if (data !== undefined && data !== null) err.body = data;
 *     src/ai/failover.js _structuredErrorCode()   candidates include error.body
 *
 * So the load-bearing line for the live fast path is `err.body = data`. If that
 * one line is dropped, every hand-built fixture stays green while the real
 * transport degrades to the pre-fix behaviour: a drained 1310 account classifies
 * as RATE_LIMITED, the cascade waits MAX_SAME_KEY_WAIT_MS and re-sends the same
 * dead key, and the turn dies on the 95s G6 backstop.
 *
 * This test therefore drives the REAL transport glue — AIEngine._callProvider ->
 * callOpenAICompatible -> (stubbed socket) -> providerError -> classifyError ->
 * UniversalFailover — and pins three facts:
 *   1. providerError() carries the provider body on `err.body` (classifier input).
 *   2. A 1310 from the chain HEAD advances to provider B (success, no waiting).
 *   3. The head is tried exactly ONCE — a same-key retry is the defect signature.
 *
 * Only the socket is faked (globalThis.fetch routed by hostname, no outbound
 * request, no credential used, no provider config touched). Elapsed is real
 * wall-clock, so the assertions are the same ones that would trip in production.
 *
 * Measured on this Mac at 772fcd445: 27ms to provider B (vs 2009ms when the body
 * is absent, i.e. the old RATE_LIMITED wander).
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const SRC = process.env.YOY_TEST_SRC || path.resolve(__dirname, "../../..");
const { AIEngine } = require(path.join(SRC, "src/ai/engine.js"));
const { classifyError, ERROR_CLASS } = require(path.join(SRC, "src/ai/failover.js"));
const { providerError } = require(path.join(SRC, "src/runtime/describe-error.js"));

/** 429 exactly as the provider ships it: machine code in the BODY. */
// The LIVE shape: the transport message degrades to a generic "429 status code"
// string while the machine code 1310 exists ONLY in the JSON body. Any fixture
// that also puts "insufficient balance" in the TEXT would pass on the message
// regex alone and could never catch the body being dropped.
const DRAINED_429_BODY = { error: { code: 1310 } };

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * Replace the socket only. Any host we did not plan for throws, so a test can
 * never silently reach the internet.
 */
function installStubFetch() {
  const hits = { head: 0, second: 0, other: [] };
  const real = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = typeof input === "string" ? input : (input && input.url) || String(input);
    const host = (() => {
      try {
        return new URL(url).host;
      } catch (_e) {
        return "";
      }
    })();

    // Chain head: the drained key.
    if (host.includes("deepseek")) {
      hits.head += 1;
      return jsonResponse(429, DRAINED_429_BODY);
    }
    // Second in the chain: healthy.
    if (host.includes("z.ai")) {
      hits.second += 1;
      return jsonResponse(200, {
        id: "stub-b",
        object: "chat.completion",
        model: "glm-5.3",
        choices: [{ index: 0, message: { role: "assistant", content: "ANSWER-FROM-B" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
      });
    }
    hits.other.push(url);
    throw new Error(`stub: unexpected outbound host "${host}" — this test must never reach the network`);
  };
  return { hits, restore: () => (globalThis.fetch = real) };
}

describe("live wire: a body-borne 1310 from the chain head fails over fast", () => {
  it("providerError keeps the provider body on err.body so classifyError can read the code", () => {
    const err = providerError(DRAINED_429_BODY, { status: 429, provider: "deepseek", model: "deepseek-flash" });
    expect(err.body).toEqual(DRAINED_429_BODY);
    expect(classifyError(err)).toBe(ERROR_CLASS.NON_RETRYABLE_QUOTA);
  });

  it("answers from provider B in well under the 2s same-key wait, trying the head exactly once", async () => {
    const stub = installStubFetch();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "g6-1310-wire-"));
    try {
      const engine = new AIEngine({ dataDir });

      // Live order from the user's routing.priorityList: deepseek first, then a
      // healthier zai-coding key. Fake keys — nothing leaves the process.
      const keys = [
        { key: "sk-test-head-deepseek", provider: "deepseek", model: "deepseek-flash" },
        { key: "sk-test-second-zai", provider: "zai-coding", model: "glm-5.3" },
      ];

      const started = Date.now();
      const result = await engine.failover.callWithFailover(
        keys,
        [{ role: "user", content: "hi" }],
        { tools: [], timeout: 60000 }, // -> 60s*1.5+5s = 95s G6 backstop, as live
        async (keyEntry, msgs, opts) => engine._callProvider(keyEntry, msgs, opts.tools, [], 60000),
      );
      const elapsed = Date.now() - started;

      expect(result.success).toBe(true);
      expect(result.provider).toBe("zai-coding");
      expect(result.response).toContain("ANSWER-FROM-B");

      // The defect signature: the drained head must NOT be re-sent.
      expect(stub.hits.head).toBe(1);
      expect(stub.hits.second).toBe(1);
      expect(stub.hits.other).toEqual([]);

      // Nowhere near the 2s RATE_LIMITED wait, let alone the 95s backstop.
      expect(elapsed).toBeLessThan(1500);
    } finally {
      stub.restore();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
