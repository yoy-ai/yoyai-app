/**
 * [P3-78 2026-10-29 fleet audit] The shell syntax guard named the WRONG quote.
 *
 * bash reports the unmatched character wrapped in its own backtick:
 *   unexpected EOF while looking for matching `''      <- the problem is '
 *   unexpected EOF while looking for matching `"'      <- the problem is "
 * The guard ran /([`"'])/ over the whole stderr, so it always matched bash's
 * LEADING BACKTICK and printed "check every ` has a partner".
 *
 * Fleet evidence (2026-10-29, three machines, every SHELL SYNTAX GUARD row in
 * the failure logs): 16 / 16 rows carry that backtick. In all of them the real
 * unmatched character was a quote — 12 rows on mini2, 3 on mini1, 1 on the
 * laptop. A hint that blames backticks sends the agent to re-read the wrong
 * character and re-send the same broken one-liner, which is exactly the
 * 24-row "unexpected EOF while looking for matching '" class.
 *
 * Now the hint names the character bash actually could not pair, and when the
 * command nests quotes across ssh / wsl / bash -lc it says so — because "escape
 * the inner quotes" is not sufficient advice when there are two layers.
 */
const { bashSyntaxCheck } = require("../../runtime/child-env.js");

const err = (r) => (r && r.error) || "";

// TODO(windows-variant): unix shell fixtures — needs Windows harness variant (Ivan/Jason lane, flagged to Charles)
describe.skipIf(process.platform === "win32")("P3-78 the quote hint names the real quote", () => {
  test("an unclosed single quote is reported as a single quote, never as a backtick", () => {
    const r = bashSyntaxCheck("echo 'oops");
    expect(r.ok).toBe(false);
    expect(err(r)).toMatch(/odd number of single quote \('\)/);
    expect(err(r)).not.toMatch(/check every ` has a partner/);
  });

  test("an unclosed double quote is reported as a double quote", () => {
    const r = bashSyntaxCheck('echo "hello world');
    expect(r.ok).toBe(false);
    expect(err(r)).toMatch(/odd number of double quote \("\)/);
    expect(err(r)).not.toMatch(/single quote/);
  });

  test("nested ssh + wsl + bash -lc quoting gets the nest-specific lesson", () => {
    // The exact shape that failed on Eric 2026-10-27T22:01:05.9~07.1Z, three
    // times in 1.2s: outer single quotes, inner escaped double quotes, and the
    // closing ' dropped.
    const cmd = 'ssh -o ConnectTimeout=12 host \'wsl -d Ubuntu-24.04 bash -lc "ls -la /mnt/c"';
    const r = bashSyntaxCheck(cmd);
    expect(r.ok).toBe(false);
    expect(err(r)).toMatch(/NESTED QUOTES/);
    expect(err(r)).toMatch(/put the inner payload in a file/);
  });

  test("a plain one-liner does not get the nested-quote lesson", () => {
    const r = bashSyntaxCheck('echo "hello world');
    expect(r.ok).toBe(false);
    expect(err(r)).not.toMatch(/NESTED QUOTES/);
    expect(err(r)).toMatch(/escaped/);
  });

  // [P3-78] The "advice stays actionable" pin had a second owner here. It is
  // now pinned once, in p3-153-syntax-guard-owns-its-own-failure.test.js, which
  // uses the identical fixture (echo 'oops) and the same three assertions plus
  // /byte-identical copy/ — a strict superset. This file keeps the quote-naming
  // pins; the message-wording contract has one owner.

  test("balanced commands are still untouched (guard must not become chatty)", () => {
    expect(bashSyntaxCheck("ls -la /tmp").ok).toBe(true);
    expect(bashSyntaxCheck('echo "a" && echo "b"').ok).toBe(true);
    expect(bashSyntaxCheck("echo 'say \"hi'").ok).toBe(true);
  });
});
