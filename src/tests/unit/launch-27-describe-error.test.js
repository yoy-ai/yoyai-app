/**
 * [launch row 27.0] describeError — ONE owner for error rendering.
 *
 * FAIL-FIRST PROOF (the bug being closed): 285 log lines read exactly
 * `data: { error: [Object] }` — util.inspect depth-2 collapsed the nested
 * error object, and the raw-HTTP lane then flattened it to a bare message
 * string, dropping name/status/provider/model/request-id. Every one of
 * those lines was a lost root cause (next to the 429/billing errors we
 * could not diagnose).
 *
 * Acceptance (verbatim from the row): feed an AI_APICallError-shaped
 * object, a plain Error, a string, and an object-with-error-field; none
 * renders `[Object]`; all include provider+model.
 */
const { describeError, providerError } = require("../../runtime/describe-error.js");

describe("launch 27.0 — describeError never renders [Object]", () => {
  const shapes = {
    "AI_APICallError-shaped object": {
      name: "AI_APICallError",
      message: "429 You exceeded your quota",
      statusCode: 429,
      requestId: "req_abc123",
    },
    "plain Error": new Error("socket hang up ECONNRESET"),
    "string": "fetch failed",
    "object-with-error-field": { error: { message: "billing hard limit reached", code: 402 } },
  };

  for (const [label, shape] of Object.entries(shapes)) {
    it(`${label}: no [Object], includes provider+model`, () => {
      const out = describeError(shape, { provider: "openai", model: "gpt-5.2-mini" });
      expect(typeof out).toBe("string");
      expect(out).not.toContain("[Object]");
      expect(out).toContain("provider=openai");
      expect(out).toContain("model=gpt-5.2-mini");
      expect(out.length).toBeGreaterThan(0);
    });
  }

  it("AI_APICallError shape surfaces name, statusCode and requestId", () => {
    const out = describeError(
      { name: "AI_APICallError", message: "429 quota", statusCode: 429, requestId: "req_abc123" },
      { provider: "anthropic", model: "claude-x" },
    );
    expect(out).toContain("AI_APICallError");
    expect(out).toContain("status=429");
    expect(out).toContain("reqId=req_abc123");
    expect(out).toContain("429 quota");
  });

  it("provider envelope { response, data } is unwrapped, not [Object]", () => {
    const out = describeError(
      { response: { ok: false, status: 402 }, data: { error: { message: "insufficient_quota" } } },
      { provider: "zai-coding", model: "glm-5.3-flash", status: 402 },
    );
    expect(out).not.toContain("[Object]");
    expect(out).toContain("insufficient_quota");
    expect(out).toContain("status=402");
    expect(out).toContain("provider=zai-coding");
  });

  it("message is bounded: a 12 KB body cannot flood the log sink", () => {
    const out = describeError(
      { message: "x".repeat(12 * 1024), statusCode: 400 },
      { provider: "openai", model: "m" },
    );
    expect(out.length).toBeLessThan(900);
  });

  it("never throws: null/undefined/circular all return a string", () => {
    const circular = {};
    circular.self = circular;
    for (const v of [null, undefined, circular, 42, {}]) {
      expect(typeof describeError(v, { provider: "p", model: "m" })).toBe("string");
    }
  });

  it("providerError keeps machine fields for failover + api-error-dump", () => {
    const err = providerError(
      { error: { message: "429 rate limited", request_id: "req_zz" } },
      { status: 429, provider: "openai", model: "gpt-5.2-mini" },
    );
    expect(err).toBeInstanceOf(Error);
    expect(err.statusCode).toBe(429);
    expect(err.provider).toBe("openai");
    expect(err.model).toBe("gpt-5.2-mini");
    expect(err.requestId).toBe("req_zz");
    expect(err.message).not.toContain("[Object]");
    expect(err.message).toContain("status=429");
    expect(err.message).toContain("429 rate limited");
  });
});
