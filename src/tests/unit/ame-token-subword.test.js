// AME token estimator — subword accuracy guard.
//
// Regression for [AME-TE-1]. The estimator is the AME's context-budget oracle:
// under-counting causes context overflow (fatal), over-counting only packs a
// slightly smaller batch (cheap). The module therefore documents "never
// under-count" as a hard contract — but the old flat "1.3 tokens per word"
// scored a 55-char camelCase identifier at 2 tokens against a real ~14.
const { estimateTokens } = require("../../runtime/ame/token-estimator.js");

describe("AME token estimator — subword accuracy", () => {
  it("does not under-count a long identifier", () => {
    const id = "getUserByAccessTokenFromSessionStoreAndRefreshIfExpired";
    const est = estimateTokens(id);
    // A real BPE tokenizer lands around 12-16 for this. Anything under 10 means
    // the estimator is back to one-flat-token-per-word and cannot be trusted.
    expect(est).toBeGreaterThanOrEqual(12);
    expect(est).toBeLessThanOrEqual(24);
  });

  it("keeps the prose calibration stable", () => {
    // Guards against "fixing" accuracy by inflating every word.
    expect(estimateTokens("the quick brown fox jumps over the lazy dog")).toBe(12);
  });

  it("keeps CJK dense (1 token per character)", () => {
    expect(estimateTokens("客戶要求系統立即完成所有檢查")).toBe(14);
  });

  it("never returns less than one token for non-empty input", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens(null)).toBe(0);
    expect(estimateTokens(undefined)).toBe(0);
    expect(estimateTokens("a")).toBeGreaterThanOrEqual(1);
  });

  it("is monotonic in length for a single unbroken run", () => {
    let prev = 0;
    for (const n of [1, 3, 10, 40, 120]) {
      const t = estimateTokens("x".repeat(n));
      expect(t).toBeGreaterThanOrEqual(prev);
      prev = t;
    }
  });
});
