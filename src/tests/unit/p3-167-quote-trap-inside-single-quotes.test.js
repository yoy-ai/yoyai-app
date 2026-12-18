/**
 * [P3-167 2026-11-01 fleet audit] The quote counter was context-blind, so the
 * shape that breaks most often was the one the `bash -n` gate waved through.
 *
 * `_oddUnescapedQuotes()` (runtime/child-env.js) skipped the character after
 * every backslash, in every context. Correct outside quotes and inside "…";
 * WRONG inside '…', where a backslash is LITERAL — `\'` does not escape the
 * apostrophe, it CLOSES the string. Fleet row, Brian 2026-11-01T10:00:21Z:
 *
 *   osascript -e 'tell application "Google Chrome" to execute front window\'s
 *                 active tab javascript "…"'
 *
 * 3 raw `'` − 1 "escaped" = even ⇒ no pre-flight ⇒ real bash parse error
 * ("unexpected EOF while looking for matching `''") ⇒ the runtime hint said
 * "unbalanced quote/heredoc — prefer writing the script to a file (save_file)",
 * which cannot help: the file gets the same bytes.
 *
 * Replay over the fleet logs (45 quote-shaped rows, 6 agents, 2026-10-27..11-01):
 * the old counter pre-flighted 23, this scanner pre-flights 27; the 4 extra rows
 * are all `\'`-in-'…' (Brian 11-01, Eric 10-27, GraceRoy 11-01 ×2) and all 4
 * reached bash and died at parse time.
 *
 * Contract:
 *   • bash's own parity rules: backslash escapes outside quotes and inside "…"
 *     and `…`; inside '…' it is literal;
 *   • the guard names the `\'` trap with its measured line:column;
 *   • the runtime hint names the quote bash could not pair and never promises a
 *     file will fix a quote;
 *   • the file advice survives only for an unclosed heredoc / compound body;
 *   • nothing here blocks a command bash itself accepts.
 */
const { bashSyntaxCheck } = require("../../runtime/child-env.js");
const {
  scanQuotes,
  isUnbalanced,
  backslashQuoteTrap,
  lineCol,
  quoteBalanceHintText,
} = require("../../runtime/loop-engine/shell-preflight/quote-balance.js");
const { attachShellHints } = require("../../runtime/loop-engine/shell-preflight.js");

const MAC = { platform: "darwin" };

// The exact Brian 2026-11-01T10:00:21Z command.
const BRIAN_OSASCRIPT =
  "osascript -e 'tell application \"Google Chrome\" to execute front window\\'s active tab javascript " +
  '"document.body.innerText.substring(0, 3000)"\' 2>&1 | head -50';

describe("P3-167 quote parity is bash-accurate, not backslash-blind", () => {
  test("fixture sanity: the fleet row really is unbalanced the way bash says", () => {
    expect(BRIAN_OSASCRIPT).toContain("\\'");
    // state, not count: bash ends inside the apostrophe-opened... no: the final
    // `'` re-opens a string that never closes.
    expect(scanQuotes(BRIAN_OSASCRIPT).state).toBe("'");
  });

  test("`\\'` inside single quotes CLOSES the string (does not escape)", () => {
    expect(isUnbalanced("echo 'it\\'s'", "'")).toBe(true);
    expect(isUnbalanced(BRIAN_OSASCRIPT, "'")).toBe(true);
  });

  test('escapes are still honored outside quotes and inside "…" and `…`', () => {
    expect(isUnbalanced('echo "a\\"b"', '"')).toBe(false);
    expect(isUnbalanced('echo \\"not a quote', '"')).toBe(false);
    expect(isUnbalanced("echo `a\\`b`", "`")).toBe(false);
    // the P3-10 fixture that must never block: 1 double quote, inside '…'
    expect(isUnbalanced("echo 'say \"hi'", '"')).toBe(false);
  });

  test("balanced commands stay balanced", () => {
    expect(scanQuotes("ls -la /tmp").state).toBe(null);
    expect(scanQuotes('cd /x && grep -rn "opts" src/').state).toBe(null);
    expect(scanQuotes("curl -s 'https://a.b/c' --max-time 10 | head -3").state).toBe(null);
  });

  test("the trap is located, and only inside a single-quoted span", () => {
    const t = backslashQuoteTrap(BRIAN_OSASCRIPT);
    expect(t).not.toBe(null);
    expect(BRIAN_OSASCRIPT[t.index]).toBe("\\");
    expect(BRIAN_OSASCRIPT.slice(t.index, t.index + 2)).toBe("\\'");
    // `\'` inside "…" is an escaped apostrophe, not the trap
    expect(backslashQuoteTrap('echo "a\\\'b"')).toBe(null);
    // and outside quotes it is a plain escape
    expect(backslashQuoteTrap("echo a\\'b")).toBe(null);
  });

  test("lineCol reports 1-based positions", () => {
    expect(lineCol("abc\ndef", 0)).toEqual({ line: 1, col: 1 });
    expect(lineCol("abc\ndef", 5)).toEqual({ line: 2, col: 2 });
  });
});

describe.skipIf(process.platform === "win32")("P3-167 the bash -n gate now sees the \\' family", () => {
  test("the Brian row is refused BEFORE the spawn, with the trap named", () => {
    const r = bashSyntaxCheck(BRIAN_OSASCRIPT);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/SHELL SYNTAX GUARD: NOTHING RAN/);
    expect(r.error).toMatch(/INSIDE a single-quoted string/);
    expect(r.error).toMatch(/line 1, column \d+/);
    expect(r.error).toMatch(/backslash as a LITERAL character/);
    expect(r.error).toMatch(/Close and re-open the string/);
    // and it must not send the caller down the save_file dead end
    expect(r.error).not.toMatch(/prefer writing the script to a file/);
  });

  test("the same trap on a real .sh file is refused too (one fix, both shapes)", () => {
    const r = bashSyntaxCheck("bash /tmp/x.sh && echo 'it\\'s done'");
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/INSIDE a single-quoted string/);
  });

  test("commands bash accepts are still passed through untouched", () => {
    expect(bashSyntaxCheck("echo 'say \"hi'").ok).toBe(true);
    expect(bashSyntaxCheck('echo "a\\"b"').ok).toBe(true);
    expect(bashSyntaxCheck('grep -rn "opts" src/').ok).toBe(true);
    // correct spelling of an apostrophe inside single quotes
    expect(bashSyntaxCheck("echo 'window'\\''s'").ok).toBe(true);
  });
});

describe("P3-167 the runtime hint names the quote instead of advising a file", () => {
  const EOF_QUOTE = "/bin/bash: -c: line 0: unexpected EOF while looking for matching `''";

  test("unpaired single quote from the `\\'` trap: cause + fix, no file advice", () => {
    const h = quoteBalanceHintText(EOF_QUOTE, BRIAN_OSASCRIPT);
    expect(h).toMatch(/unpaired single quote/);
    expect(h).toMatch(/line 1, column \d+/);
    expect(h).toMatch(/LITERAL/);
    expect(h).toMatch(/'window'\\''s'/);
    expect(h).toMatch(/cannot parse, and a file gets the same bytes/);
  });

  test("unpaired double quote with no trap: names the still-open quote position", () => {
    const h = quoteBalanceHintText(
      "/bin/bash: -c: line 0: unexpected EOF while looking for matching `\"'",
      'echo "hello',
    );
    expect(h).toMatch(/double quote/);
    expect(h).toMatch(/line 1, column 6 is still open/);
    expect(h).toMatch(/a file does not repair a quote/);
  });

  test("attachShellHints surfaces it on a failed shell result", () => {
    const r = attachShellHints(
      { success: false, error: EOF_QUOTE, output: "" },
      "osascript -e 'tell \"x\" front window\\'s'",
      MAC,
    );
    expect(r.error).toMatch(/unpaired single quote/);
    expect(r.error).not.toMatch(/prefer writing the script to a file/);
  });

  test("a bare unclosed heredoc body keeps the file advice (bash never saw it)", () => {
    const r = attachShellHints(
      { success: false, error: "/bin/bash: -c: line 3: syntax error: unexpected end of file", output: "" },
      "cat <<EOF\nbody here\necho done",
      MAC,
    );
    expect(r.error).toMatch(/unbalanced quote\/heredoc/);
    expect(r.error).toMatch(/Write it to a file/);
  });

  test("non-quote failures produce no quote hint", () => {
    expect(quoteBalanceHintText("bash: foo: command not found", "foo")).toBe(null);
    expect(quoteBalanceHintText("", "")).toBe(null);
    expect(quoteBalanceHintText(null, null)).toBe(null);
  });
});
