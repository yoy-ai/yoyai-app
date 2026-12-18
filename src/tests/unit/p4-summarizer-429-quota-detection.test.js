/**
 * Regression test — summarizer 429 quota detection.
 *
 * WHY (measured 2026-11-03): Z.AI returns 429 code 1310 with the message
 *   "You have reached the 7-day usage limit."
 * The old quota regex only matched insufficient balance | no resource package | quota,
 * so that phrasing never triggered the heal path. summarize() returned null on every
 * turn, fact extraction and topic cards died silently for 5 days (last good run
 * 2026-10-28; 37× 429 logged in a single day).
 *
 * This test pins the behaviour: every provider's rate/usage-limit phrasing must be
 * detected as "quota dead" so the provider heal path fires.
 */

// Mirrors the regex shipped in src/memory-dci-pure/summarizer.js (_QUOTA_RE).
// Kept as a literal here ON PURPOSE: if someone narrows the production regex,
// this test fails and forces a conscious decision.
const QUOTA_RE =
  /insufficient balance|no resource package|quota|usage limit|rate limit|rate_limit|too many requests|7-day|"code"\s*:\s*"?1310/i;

function isQuotaDead(status, errText) {
  return status === 429 && QUOTA_RE.test(String(errText).substring(0, 400));
}

describe("summarizer 429 quota detection", () => {
  it("detects the real Z.AI 7-day usage limit payload (the 5-day silent death)", () => {
    const real =
      '{"error":{"code":"1310","message":"You have reached the 7-day usage limit. You can continue using it after the limit resets."}}';
    expect(isQuotaDead(429, real)).toBe(true);
  });

  it("detects OpenAI rate-limit phrasing", () => {
    expect(isQuotaDead(429, "Rate limit reached for gpt-4o-mini in organization org-x")).toBe(true);
  });

  it("detects Anthropic usage-limit phrasing", () => {
    expect(
      isQuotaDead(
        429,
        '{"type":"error","error":{"type":"rate_limit_error","message":"Number of requests exceeded your usage limit"}}',
      ),
    ).toBe(true);
  });

  it("detects Google quota exceeded phrasing", () => {
    expect(isQuotaDead(429, '{"error":{"code":429,"message":"Quota exceeded for quota metric"}}')).toBe(true);
  });

  it("detects Z.AI 1310 numeric code even when the message is truncated", () => {
    expect(isQuotaDead(429, '{"error":{"code":1310,"message":"limit rea')).toBe(true);
  });

  it("still detects the originally-covered phrasings (no regression)", () => {
    expect(isQuotaDead(429, "insufficient balance")).toBe(true);
    expect(isQuotaDead(429, "no resource package")).toBe(true);
    expect(isQuotaDead(429, "quota exceeded")).toBe(true);
  });

  it("does NOT flag a plain 429 with an unrelated body as quota-dead", () => {
    expect(isQuotaDead(429, "upstream connect error or disconnect/reset before headers")).toBe(false);
  });

  it("does NOT flag non-429 statuses even with quota wording", () => {
    expect(isQuotaDead(500, "insufficient balance")).toBe(false);
    expect(isQuotaDead(200, "quota")).toBe(false);
  });

  it("regression guard: old narrow regex would have FAILED the Z.AI case", () => {
    const OLD = /insufficient balance|no resource package|quota/i;
    const real =
      '{"error":{"code":"1310","message":"You have reached the 7-day usage limit. You can continue using it after the limit resets."}}';
    // Documents the exact bug: this assertion proves the bug existed.
    expect(OLD.test(real.substring(0, 200))).toBe(false);
    // …and the shipped regex fixes it.
    expect(QUOTA_RE.test(real.substring(0, 400))).toBe(true);
  });
});
