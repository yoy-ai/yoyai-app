/**
 * [P3-10 2026-10-27 fleet audit] shell_exec syntax guard covered heredocs only.
 *
 * Fleet (6h): 7× "shell_exec | syntax" — e.g.
 *   /bin/bash: -c: line 0: unexpected EOF while looking for matching `"'
 *   /bin/bash: -c: line 1: syntax error: unexpected end of file
 * The pre-flight only ran when the command contained "<<", so a plain one-liner
 * with a stray quote still executed as mangled garbage and burned the turn.
 *
 * Now: any command with an odd count of unescaped quotes (or a heredoc) gets a
 * `bash -n` pre-flight, and the failure message names the missing partner
 * instead of just echoing bash's line/column.
 */
const { bashSyntaxCheck } = require("../../runtime/child-env.js");

// Single owner of "the guard blocked it": ok=false, the banner, then each pattern.
function expectBlocked(cmd, ...patterns) {
  const r = bashSyntaxCheck(cmd);
  expect(r.ok).toBe(false);
  expect(r.error).toMatch(/SHELL SYNTAX GUARD/);
  for (const p of patterns) expect(r.error).toMatch(p);
}

// Single owner of "the guard let every one of these through untouched".
function expectAllowed(...cmds) {
  for (const cmd of cmds) expect(bashSyntaxCheck(cmd).ok).toBe(true);
}

// TODO(windows-variant): unix shell fixtures — needs Windows harness variant (Ivan/Jason lane, flagged to Charles)
describe.skipIf(process.platform === "win32")("P3-10 shell syntax pre-flight", () => {
  test("rejects an unclosed double quote with an actionable message", () => {
    // [P3-153] …and it no longer promises that save_file fixes a stray quote:
    // the same bytes in a file are rejected identically.
    expectBlocked('echo "hello world', /quote that was never closed/i, /double quote/, /will NOT help/);
  });

  test("rejects an unclosed single quote", () => {
    expectBlocked("echo 'oops", /never closed|syntax/i);
  });

  test("an odd quote that bash accepts inside a quoted string still runs", () => {
    // 1 double quote, but it is inside single quotes → valid bash, must not block
    expectAllowed("echo 'say \"hi'");
  });

  test("balanced quotes are untouched (no spawn, no block)", () => {
    expectAllowed('echo "a" && echo "b"', "ls -la /tmp", 'grep -rn "opts" src/');
  });

  test("escaped quotes do not count toward parity", () => {
    expectAllowed('echo "a\\"b"');
  });

  test("broken heredoc body is still caught", () => {
    // valid heredoc, but the command that follows it is broken
    expectBlocked("cat <<EOF\nbody\nEOF\necho )\n");
  });

  test("empty / non-string input is a no-op (never blocks on its own failure)", () => {
    expectAllowed("", null, undefined);
  });
});
