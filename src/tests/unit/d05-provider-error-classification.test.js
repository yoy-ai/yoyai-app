/**
 * D05-F001 — provider error classification must not be one-size-fits-all.
 *
 * FAIL-FIRST PROOF (regression for the bug fixed 2026-10-12):
 * agent.js `isRetryableProviderError` listed only {502,503} as retryable 5xx.
 * A transient HTTP 500 (Internal Server Error) or 504 (Gateway Timeout) from
 * the primary provider therefore returned false → the turn DIED with a generic
 * error instead of cascading to a healthy key. That contradicted the system's
 * other two classifiers:
 *   - api-health-monitor._classifyError: `code >= 500 → SERVER_ERROR` (transient)
 *   - failover.classifyError: 5xx unmatched → UNKNOWN → legacy "next key"
 * All 5xx are server-side transients, so the cascade must cover the whole range.
 *
 * Uses Vitest globals (describe/it/expect) — matches sibling unit tests.
 */
const { isRetryableProviderError } = require("../../runtime/sdk/agent.js");

describe("D05-F001 — isRetryableProviderError 5xx coverage", () => {
  it("cascades on ALL 5xx (500–599), not just 502/503", () => {
    for (const status of [500, 501, 502, 503, 504, 505, 507, 599]) {
      expect(isRetryableProviderError({ status, message: "server error" })).toBe(true);
    }
  });

  it("still cascades on rate-limit / payment / quota statuses", () => {
    expect(isRetryableProviderError({ status: 429, message: "" })).toBe(true);
    expect(isRetryableProviderError({ status: 402, message: "" })).toBe(true);
  });

  it("401 is retryable (multi-key: try the next key)", () => {
    expect(isRetryableProviderError({ status: 401, message: "unauthorized" })).toBe(true);
  });

  it("does NOT cascade on deterministic client errors (400-ish, no retry marker)", () => {
    expect(isRetryableProviderError({ status: 400, message: "bad request" })).toBe(false);
    expect(isRetryableProviderError({ status: 422, message: "unprocessable entity" })).toBe(false);
  });

  it("context-length-exceeded stays NON-retryable (same payload fails on any key)", () => {
    expect(
      isRetryableProviderError({
        status: 400,
        message: "context_length_exceeded: maximum context length is 128000 tokens",
      }),
    ).toBe(false);
  });

  it("network drops (ECONNRESET / EPIPE / fetch failed) cascade", () => {
    expect(isRetryableProviderError({ message: "socket hang up ECONNRESET" })).toBe(true);
    expect(isRetryableProviderError({ message: "fetch failed" })).toBe(true);
  });

  it("empty / malformed error objects never throw and default to non-retryable", () => {
    expect(isRetryableProviderError({})).toBe(false);
    expect(isRetryableProviderError(null)).toBe(false);
    expect(isRetryableProviderError(undefined)).toBe(false);
  });
});
