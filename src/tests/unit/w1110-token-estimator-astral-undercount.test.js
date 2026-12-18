// AME token estimator — astral-plane under-count guard (W1110).
//
// Regression for [AME-TE-2]. token-estimator.js documents a hard contract:
//
//   "We need a CONSERVATIVE estimate that never under-counts badly —
//    under-counting causes context overflow, which is fatal; over-counting
//    just packs a slightly smaller batch, which is cheap."
//   "Calibrated ... to err HIGH (never low)."
//
// But the punctuation bucket counted UTF-16 CODE UNITS (`p.length`) and then
// divided by CHARS_PER_PUNCT_TOKEN = 4. Every astral-plane character (emoji,
// CJK Extension B, most modern symbols) is a surrogate PAIR — 2 code units —
// so two whole emoji scored as a single token. Measured before the fix:
//
//   "😀" x10            -> 5 tokens   (a real BPE lands 20-30)   ~4-6x LOW
//   U+20000 x4          -> 2 tokens   (equivalent BMP CJK: 4)   ~2-4x LOW
//   "OK 收到 😀👍🎉 明天見！" -> 9 tokens (real ~14-17)          ~1.6-1.9x LOW
//
// That is exactly the failure mode the module header calls fatal: emoji-dense
// chat turns (the AME carries Telegram/WhatsApp traffic) silently under-fill
// the budget and the packed working set overflows the real window.
const { estimateTokens } = require("../../runtime/ame/token-estimator.js");

const ASTRAL_CJK = String.fromCodePoint(0x20000); // CJK Extension B
const EMOJI = "\u{1F600}";

describe("AME token estimator — astral-plane under-count (AME-TE-2)", () => {
  it("A: never floors a run of emoji to one token per two emoji", () => {
    const ten = EMOJI.repeat(10);
    const est = estimateTokens(ten);
    // Conservative floor: 2 tokens per astral character (a surrogate pair plus
    // the multi-byte merge real BPEs perform). Pre-fix this was 5.
    expect(est).toBeGreaterThanOrEqual(20);
    // And it must stay in the same ballpark as real tokenizers, not explode.
    expect(est).toBeLessThanOrEqual(40);
  });

  it("B: a single emoji is never cheaper than a single CJK ideograph", () => {
    // The module scores BMP CJK at ~1 token/char. An astral char costs REAL
    // tokenizers strictly more, so it must not estimate lower.
    const oneEmoji = estimateTokens(EMOJI);
    const oneCjk = estimateTokens("\u4f60"); // 你
    expect(oneEmoji).toBeGreaterThanOrEqual(oneCjk);
  });

  it("C: astral CJK extension B is not counted as 2 code units / 4", () => {
    const four = ASTRAL_CJK.repeat(4);
    const est = estimateTokens(four);
    // Equivalent-count BMP CJK ("你好世界") estimates 4. Astral must not be
    // cheaper than its BMP equivalent.
    expect(est).toBeGreaterThanOrEqual(estimateTokens("\u4f60\u597d\u4e16\u754c"));
    expect(est).toBeGreaterThanOrEqual(8);
  });

  it("D: an emoji-dense telegram turn does not under-fill the budget", () => {
    const msg = "OK \u6536\u5230 " + EMOJI + "\u{1F44D}\u{1F389} \u660e\u5929\u898b\uff01";
    const est = estimateTokens(msg);
    // Pre-fix: 9. Real tokenizers: ~14-17. We only require "not badly low".
    expect(est).toBeGreaterThanOrEqual(12);
  });

  it("E: monotonic — adding an emoji never lowers the estimate", () => {
    let prev = estimateTokens("hello");
    for (let i = 0; i < 6; i++) {
      const next = estimateTokens("hello" + EMOJI.repeat(i + 1));
      expect(next).toBeGreaterThanOrEqual(prev);
      prev = next;
    }
  });

  // ---- back-compat: the calibration the rest of the AME depends on ----
  it("F: pure-ASCII calibration is unchanged", () => {
    expect(estimateTokens("the quick brown fox jumps over the lazy dog")).toBe(12);
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens(null)).toBe(0);
    expect(estimateTokens(undefined)).toBe(0);
    // ASCII punctuation still rides the 4-chars-per-token bucket.
    expect(estimateTokens("!!!!!!!!!!!!!!!!")).toBe(4);
  });

  it("G: BMP CJK calibration is unchanged", () => {
    expect(estimateTokens("\u4f60\u597d\u4e16\u754c\u6e2c\u8a66")).toBe(6);
  });

  it("H: never throws on a non-coercible value (contract: always an integer)", () => {
    expect(() => estimateTokens(Object.create(null))).not.toThrow();
    expect(Number.isInteger(estimateTokens(Object.create(null)))).toBe(true);
    const hostile = {
      toString() {
        throw new Error("boom");
      },
    };
    expect(() => estimateTokens(hostile)).not.toThrow();
    expect(Number.isInteger(estimateTokens(hostile))).toBe(true);
  });
});
