/**
 * P3-45 — plan-cap wording must be classified RETRYABLE so the stream error
 * cascades to the next provider instead of surfacing a dead error bubble.
 *
 * Fleet incident 2026-10-28 10:47Z (David, Boss-reported "no response"):
 *   z.ai returned `429 code 1310` → "You have reached the 7-day usage limit.
 *   You can continue using it after 2026-10-28 21:50:00."
 *   The stream-error classifier matched `used.up|exhaust|balance|...` but NOT
 *   "usage limit" → _streamErrRetryable stayed false → the friendly
 *   "AI quota exceeded" bubble was delivered and the funded DeepSeek key was
 *   never tried, even though the same turn's outer catch would have cascaded.
 *   Two bubbles then appeared (error + the answer from a later manual retry).
 *
 * Root cause is classifier drift: agent-helpers.isRetryableProviderError already
 * matched `usage.limit`, this hand-maintained duplicate did not.
 */
const { normalizeStreamError } = require("../../runtime/sdk/stream-error-normalizer");

function classify(errMsg) {
  const r = normalizeStreamError({
    chunk: { error: { message: errMsg } },
    fullText: "",
    fullTextIsError: false,
    maskSecrets: (s) => s,
    friendlyError: (m) => `Error: ${m}`,
    logger: { debug() {}, warn() {}, info() {} },
  });
  return r.streamErrRetryable;
}

describe("P3-45 plan-cap stream error classification", () => {
  it("cascades on z.ai 7-day usage limit", () => {
    expect(
      classify(
        "Failed after 4 attempts. Last error: You have reached the 7-day usage limit. You can continue using it after 2026-10-28 21:50:00. If you need overage pay-as-you-go access, please contact your admin to enable it.",
      ),
    ).toBe(true);
  });

  it("cascades on usage_limit_reached / weekly limit variants", () => {
    expect(classify("usage_limit_reached")).toBe(true);
    expect(classify("You have reached your weekly usage limit.")).toBe(true);
  });

  it("still cascades on the older plan-cap wordings", () => {
    expect(classify("Insufficient Balance (request_id: abc)")).toBe(true);
    expect(classify("You have exceeded your quota")).toBe(true);
  });

  it("does NOT cascade on a genuine content-policy rejection", () => {
    expect(classify("Content policy violation: request blocked by safety")).toBe(false);
  });
});
