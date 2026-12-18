/**
 * [2026-11-24 P0] A 429 whose GLM body carries {"error":{"code":"1310"}} must
 * advance to the NEXT provider immediately. It must never be treated as a
 * transient rate limit, and it must never wait out the G6 backstop.
 *
 * Live symptom (fleet-wide, 2026-11-24): a zai-coding key with a drained
 * balance answered HTTP 429 with body {"error":{"code":"1310"}}. classifyError()
 * only ever read `error.message`, while the provider SDK surfaces the body on
 * `error.response.data` — so the existing code-1310 regex never matched. The
 * error fell through to RATE_LIMITED, whose contract is "wait, then retry the
 * SAME key", so the cascade slept (up to MAX_SAME_KEY_WAIT_MS = 30s) on a key
 * that could never succeed and re-sent it. The turn then died on the 95s G6
 * backstop (err.code = ETIMEDOUT) instead of answering from a healthy provider.
 *
 * Alternatives already ruled out by measurement (Charles, 13:06, from this Mac):
 *   ~2,040 prompt tokens -> 0.52s
 *   ~18,040 prompt tokens -> 1.01s
 *   ~54,040 prompt tokens -> 0.97s
 *   ~108,040 prompt tokens -> 1.15s   (all HTTP 200, max_tokens=8)
 * Context size is not the cause and the provider is not slow. The stall is on
 * our side, around the HTTP call.
 *
 * Contract under test (src/ai/failover.js):
 *   1. classifyError() must read the response BODY, not just error.message.
 *   2. A 1310 must classify as NON_RETRYABLE_QUOTA (park 30min, next provider).
 *   3. The cascade must reach provider B exactly once, without a same-key retry.
 *   4. Whole call must finish far inside any backstop budget (95s here), and
 *      well under the 1s same-key rate-limit wait.
 *
 * NOTE: vitest-format on purpose — bare describe/it/expect (CommonJS require).
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const SRC = process.env.YOY_TEST_SRC || path.resolve(__dirname, "../../..");
const { UniversalFailover, classifyError, ERROR_CLASS } = require(path.join(SRC, "src/ai/failover.js"));

/** A 429 exactly as the provider SDK delivers it: generic message, body on .response.data. */
function bodyOnly1310() {
  const err = new Error("Request failed with status code 429");
  err.status = 429;
  err.response = {
    status: 429,
    headers: { "retry-after": "1" },
    data: { error: { code: "1310", message: "insufficient balance quota" } },
  };
  return err;
}

function makeFailover() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "g6-1310-"));
  return { fo: new UniversalFailover({ dataDir }), dataDir };
}

const KEYS = [
  { key: "sk-dead-a", provider: "glm", model: "glm-5.3", name: "A-drained" },
  { key: "sk-live-b", provider: "deepseek", model: "deepseek-chat", name: "B-healthy" },
];

describe("429 + body-only code 1310 advances to the next provider", () => {
  it("classifies a body-borne 1310 as terminal quota (root cause)", () => {
    expect(classifyError(bodyOnly1310())).toBe(ERROR_CLASS.NON_RETRYABLE_QUOTA);
  });

  it("answers from provider B without retrying A and without waiting a backstop", async () => {
    const { fo } = makeFailover();
    const calls = { a: 0, b: 0 };

    const callFn = async (keyEntry) => {
      if (keyEntry.provider === "glm") {
        calls.a += 1;
        throw bodyOnly1310();
      }
      calls.b += 1;
      return { response: "from-B", usage: null };
    };

    const started = Date.now();
    const result = await fo.callWithFailover(
      KEYS,
      [{ role: "user", content: "hi" }],
      {
        // 1.5 * 60000 + 5000 = 95s backstop, i.e. the live G6 budget.
        timeout: 60000,
      },
      callFn,
    );
    const elapsed = Date.now() - started;

    // Turn must succeed on B.
    expect(result.success).toBe(true);
    expect(result.provider).toBe("deepseek");
    expect(result.response).toBe("from-B");

    // B invoked once; A tried exactly once (a same-key retry is the defect).
    expect(calls.b).toBe(1);
    expect(calls.a).toBe(1);

    // No 1s rate-limit sleep, no 30s same-key wait, no 95s backstop.
    expect(elapsed).toBeLessThan(400);
  });
});
