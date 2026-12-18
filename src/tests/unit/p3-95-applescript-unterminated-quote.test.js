/**
 * [P3-95 2026-10-30] The third wording of -2741: an unterminated string literal.
 *
 * GraceRoy, mission m-mvrz9khm, three rows in one mission (2026-10-29 UTC):
 *   08:12Z `300:301: syntax error: Expected “"” but found unknown token. (-2741)`
 *          (osascript -e body whose JS payload lost its backslashes)
 *   08:13Z `379:380: … same wording …`
 *   10:04Z `566:566: syntax error: Expected “"” but found end of script. (-2741)`
 *          (p6_nav_storefront_2102.applescript)
 * All three were answered by the P3-26 rule, whose repair is "the named token is
 * usually a reserved word used as a variable … rename to `stx`". For this wording
 * the named token is the QUOTE CHARACTER — the closer the parser wanted — so the
 * advice points at identifiers while the defect is one unbalanced quote. The
 * generic text also quoted a fixed `488:490:` example that matched none of these
 * rows (566:566, 300:301), which reads like real output and misleads.
 *
 * Every string below is a real recorded failure, byte-for-byte.
 */
const { shellHint } = require("../../runtime/shell-hints.js");

describe("P3-95 unterminated AppleScript string literal (-2741)", () => {
  const FLEET = [
    '300:301: syntax error: Expected “"” but found unknown token. (-2741)',
    '379:380: syntax error: Expected “"” but found unknown token. (-2741)',
    '566:566: syntax error: Expected “"” but found end of script. (-2741)',
    '/Users/macmini1/YOY/GraceRoy/workspace/missions/m-mvrz9khm/p6_nav_storefront_2102.applescript:566:566: script error: Expected “"” but found end of script. (-2741)',
  ];

  test.each(FLEET)("names the unclosed literal: %s", (err) => {
    const h = shellHint(err, "");
    expect(h).toBeTruthy();
    expect(h).toMatch(/unterminated/i);
    expect(h).toMatch(/string literal/i);
    // the quoted character is the CLOSER being searched for, not a bad name
    expect(h).toMatch(/closer/i);
  });

  test("does not send the model to rename identifiers", () => {
    for (const err of FLEET) {
      const h = shellHint(err, "");
      expect(h).not.toMatch(/reserved word/i);
      expect(h).not.toMatch(/rename/i);
      // dialect advice belongs to `Expected expression but found unknown token`
      expect(h).not.toMatch(/JXA|JavaScript\)? and cannot parse/i);
    }
  });

  test("gives the transport fix that actually works (file, not nested -e)", () => {
    const h = shellHint(FLEET[0], "");
    expect(h).toMatch(/osascript \/tmp\/|save_file/);
    // the nesting explanation is the reason the quote disappeared
    expect(h).toMatch(/same character|nesting/i);
  });

  test("no stale character range is quoted as if it were this failure's", () => {
    for (const err of FLEET) {
      expect(shellHint(err, "")).not.toContain("488:490");
    }
    // …and the generic -2741 rule lost its hardcoded example too
    expect(shellHint("488:490: syntax error: Expected expression but found “st”. (-2741)", "")).not.toContain(
      "488:490",
    );
  });

  test("regression: the reserved-word rule still owns `found “st”`", () => {
    const h = shellHint("258:260: syntax error: Expected expression but found “st”. (-2741)", "");
    expect(h).toMatch(/reserved word|keyword/);
    expect(h).toMatch(/rename/i);
  });

  test("regression: P3-92 still owns `Expected end of line … but found identifier`", () => {
    const h = shellHint("471:478: script error: Expected end of line but found identifier. (-2741)", "");
    expect(h).toMatch(/AXFocusedUIElement/);
    expect(h).not.toMatch(/unterminated/i);
  });

  test("a -2740 quote-after-identifier is a different class and stays untouched", () => {
    expect(shellHint('1:3: error: A identifier can’t go after this “\\"”. (-2740)', "")).toBeNull();
  });
});
