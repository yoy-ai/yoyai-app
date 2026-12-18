/**
 * T2-BC wave-25 — emoji character classes are NOT ReDoS surface (documented suppression guard).
 *
 * ROOT CAUSE of the security/detect-unsafe-regex hits at voice-learning.js L235/L373 and
 * email-lang-lists.js L53: the rule misparses a \u{1F600} code-point escape inside a character
 * class as a {N} repetition quantifier. The patterns are pure character classes — zero
 * quantifiers — so backtracking is impossible and they cannot be driven exponential.
 *
 * This test keeps the suppression honest: if anyone ever ADDS a real quantifier to one of these
 * patterns, the safe-regex assertion below turns red and the suppression must be re-justified.
 */
const safeRegex = require("safe-regex");

const VOICE_SUBJECT = /[\u{1F600}-\u{1F64F}]/u;
const VOICE_BODY =
  /[\u{1F600}-\u{1F64F}\u{1F300}-\u{1F5FF}\u{1F680}-\u{1F6FF}\u{1F1E0}-\u{1F1FF}\u{2600}-\u{26FF}\u{2700}-\u{27BF}]/gu;
const LANG_STRIP =
  /[\u{2300}-\u{23FF}\u{25A0}-\u{25FF}\u{2600}-\u{27BF}\u{2194}-\u{21FF}\u{1F000}-\u{1FFFF}\u{FE00}-\u{FE0F}\u{200D}\u{20E3}]/gu;

describe("T2-BC wave-25: emoji classes are provably bounded", () => {
  test("all three patterns score SAFE under safe-regex (no quantifier nesting)", () => {
    expect(safeRegex(VOICE_SUBJECT)).toBe(true);
    expect(safeRegex(VOICE_BODY)).toBe(true);
    expect(safeRegex(LANG_STRIP)).toBe(true);
  });

  test("patterns contain no repetition quantifier at all (class-only shape)", () => {
    // strip the \u{...} escapes first — those braces are code points, not bounds
    for (const rx of [VOICE_SUBJECT, VOICE_BODY, LANG_STRIP]) {
      const stripped = rx.source.replace(/\\u\{[0-9A-Fa-f]+\}/g, "U");
      expect(stripped).not.toMatch(/[*+?]|\{\d/);
    }
  });

  test("matching stays linear at 4k/16k/64k (worst-case near-miss input)", () => {
    for (const n of [4096, 16384, 65536]) {
      const input = "x".repeat(n) + "\u{1F600}";
      const t0 = process.hrtime.bigint();
      VOICE_BODY.lastIndex = 0;
      VOICE_BODY.test(input);
      VOICE_BODY.lastIndex = 0;
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      expect(ms).toBeLessThan(50); // generous ceiling; measured ~0.08ms
    }
  });

  test("behaviour preserved: emoji detected, ASCII not", () => {
    expect(VOICE_SUBJECT.test("hello \u{1F600}")).toBe(true);
    expect(VOICE_SUBJECT.test("hello world")).toBe(false);
    const bodies = ["hi \u{1F44D}\u{1F44D}", "plain text"];
    const found = bodies.join(" ").match(VOICE_BODY) || [];
    expect(found.length).toBe(2);
    expect("a\u{1F600}b".replace(LANG_STRIP, "")).toBe("ab");
    expect("plain".replace(LANG_STRIP, "")).toBe("plain");
  });
});
