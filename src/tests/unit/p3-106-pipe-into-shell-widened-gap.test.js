/**
 * [P3-106 guard] The pipe-into-shell stand-down must survive "hardening".
 *
 * WHY THIS FILE EXISTS
 * PR #3145 (T2-BC wave-12) proposed bounding the pipe-into-shell literal to
 *   /\|\s{0,8}(?:\S{1,256}\s{1,8}){0,16}(?:bash|sh|zsh|wsl)\b|\bbash\s{1,8}-s\b/
 * Its stated motive was ReDoS. Re-measured on 2026-11-16 against the real trigger
 * input (a body beginning with a pipe), best-of-5, doubling 16->128KB:
 *
 *   worst doubling ratio OLD = 2.16 (LINEAR), 0.27ms @128KB — not the 1607.9ms
 *   the PR claimed, so the quadratic premise does not reproduce. Main's wave-23
 *   argument holds: `\S` and `\s` are disjoint classes, so `(?:\S+\s+)*` cannot
 *   re-split the same text and there is no exponential ambiguity.
 *
 * But the measurement was not the only defect. Every `{0,n}` bound in that patch
 * silently NARROWS detection, and nothing in the suite pinned the envelope, so
 * the narrowing passed CI. Compared against current main, the bounded literal
 * stops standing down (i.e. starts reporting a bogus "syntax token" diagnosis
 * instead of letting P3-36 own the transport) for three input classes:
 *
 *   - gap >= 9 spaces before the interpreter   (`cat f.py |         bash`)
 *   - a token >= 257 chars before it           (long env prefixes / pasted ids)
 *   - more than 16 tokens before it
 *
 * Each case below is a REAL shape a user produces by aligning a pipe. The
 * assertion is deliberately `null`: stand-down is the contract — this rule must
 * not speak over P3-36's transport diagnosis on a pipe-into-shell command.
 *
 * If a future patch wants tighter bounds, it must either keep these shapes
 * standing down or change the stand-down contract on purpose, with its own
 * measurement. Silently losing coverage fails here first.
 */
const { _bashSyntaxTokenHint } = require("../../runtime/loop-engine/shell-preflight.js");

/** stderr shape that puts `_bashSyntaxTokenHint` past its own early return. */
const SYNTAX_ERR =
  "bash: -c: line 0: syntax error near unexpected token `('\\n" + 'bash: -c: line 0: `python3 -c "x"\'\\n';

const INTERPRETERS = ["bash", "sh", "zsh", "wsl"];

describe("P3-106 pipe-into-shell stand-down survives bounded-regex hardening", () => {
  test("tight and short-gap forms keep standing down (the original cases)", () => {
    for (const interp of INTERPRETERS) {
      expect(_bashSyntaxTokenHint(`cat f.py |${interp}`, SYNTAX_ERR)).toBeNull();
      expect(_bashSyntaxTokenHint(`cat f.py | ${interp}`, SYNTAX_ERR)).toBeNull();
      expect(_bashSyntaxTokenHint(`cat f.py |         ${interp}`, SYNTAX_ERR)).toBeNull();
    }
  });

  test("an aligned pipe with 9+ spaces of gap is still a pipe, not a token edit", () => {
    // 8 is the boundary of wave-12's `\s{0,8}`; 9 is the first width it loses.
    for (const gap of [8, 9, 10, 12, 16, 32, 64, 128]) {
      const cmd = `cat f.py |${" ".repeat(gap)}bash`;
      expect(_bashSyntaxTokenHint(cmd, SYNTAX_ERR)).toBeNull();
    }
  });

  test("a long token before the interpreter is still a pipe, not a token edit", () => {
    // 256 is the boundary of wave-12's `\S{1,256}`; 257 is the first it loses.
    for (const len of [16, 64, 128, 256, 257, 300, 512]) {
      const cmd = `|${"x".repeat(len)} bash`;
      expect(_bashSyntaxTokenHint(cmd, SYNTAX_ERR)).toBeNull();
    }
  });

  test("more than 16 tokens before the interpreter still stands down", () => {
    // 16 is wave-12's `{0,16}` cap; 17 is the first count it loses.
    for (const count of [8, 16, 17, 20, 32]) {
      const cmd = `|${Array.from({ length: count }, (_, i) => `a${i}`).join(" ")} bash`;
      expect(_bashSyntaxTokenHint(cmd, SYNTAX_ERR)).toBeNull();
    }
  });

  test("the wide-gap shapes are genuinely reachable, not synthetic-only", () => {
    // Shapes taken from how aligned pipelines are actually written.
    const real = [
      "cat /tmp/step.py |      bash", // column-aligned
      "printf %s |        bash",
      "xh -r -p |        /usr/bin/env TOK=1  bash",
      "curl -s u |          sh",
    ];
    for (const cmd of real) {
      expect(_bashSyntaxTokenHint(cmd, SYNTAX_ERR)).toBeNull();
    }
  });

  test("stand-down is scoped: an ordinary bad token still gets its diagnosis", () => {
    // The guard must not turn the whole rule off — only the pipe shapes.
    const cmd = "echo hi > f { echo RC=$?; }";
    expect(_bashSyntaxTokenHint(cmd, SYNTAX_ERR)).not.toBeNull();
  });
});
