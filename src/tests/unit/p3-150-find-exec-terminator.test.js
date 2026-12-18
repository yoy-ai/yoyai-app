/**
 * P3-150 — `find: -exec: no terminating ";" or "+"`.
 *
 * Evidence: HugoDay failure log 2026-10-31T23:15:24 / :31 / :34 / :36 / :44 —
 * five identical white turns inside 90 s. The logged command text ended
 * `... {} \";`, i.e. an escaped QUOTE plus a bare semicolon, so the shell ate
 * the terminator and find aborted. Every one of those rows got the generic
 * P3-79 catch-all, which quotes the message but never names the fix, and the
 * model rewrote the same token five times.
 *
 * Contract under test:
 *  1. a find `-exec` terminator complaint produces the spelling fix;
 *  2. the `\";` variant is named as the cause;
 *  3. `;` / `&&` shape claims are withdrawn (the command DID run);
 *  4. a find failure with any other cause produces nothing;
 *  5. Windows keeps the PowerShell branch (find never runs there).
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const MOD = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight", "find-exec.js");
const { shellPreflightHints } = require(SRC);
const { _findExecTerminatorHint } = require(MOD);
const { fail, hints } = require("../helpers/shell-preflight-fail.js");

const SEMI_CLAIM = /`;` multi-statement lines are unreliable/;
const CHAIN_CLAIM = /in a `&&` chain, ANY failing step/;
const CATCH_ALL = /this command DID run and the stderr above names what failed/;
const SPELLING = /`-exec` must end with a terminator/;

/** The exact logged HugoDay command, decoded from its JSON args. */
const BAD_CMD =
  'find /Users/macmini1/YOY/HugoDay/AME -maxdepth 1 -type f -name \'*.json\' -exec sh -c \'echo "== $1 =="; cat "$1"\' _ {} \\";';
const FIND_TAIL = 'find: -exec: no terminating ";" or "+"\nExit code 1 with no stderr.';

describe("P3-150 — find's own `-exec` terminator complaint", () => {
  test("G1: the canonical HugoDay row gets the spelling fix, not the catch-all", () => {
    const h = hints(BAD_CMD, FIND_TAIL);
    assert.strictEqual(h.length, 1, "expected exactly one hint, got: " + JSON.stringify(h));
    const [mine] = h;
    assert.match(mine, SPELLING);
    assert.match(mine, /backslash then semicolon/, "must name the correct spelling");
    assert.match(mine, /`-exec wc -c \{\} \+`/, "must offer the escape-free `+` form");
    assert.match(mine, /escaped the QUOTE, not the semicolon/, 'must name the `\\";` cause');
    assert.match(mine, /do NOT split the call/, "must withdraw the split advice");
    assert.doesNotMatch(mine, SEMI_CLAIM);
    assert.doesNotMatch(mine, CHAIN_CLAIM);
    assert.doesNotMatch(mine, CATCH_ALL);
  });

  test('G2: GNU wording fires too, without pinning the `\\";` cause', () => {
    const cmd = "cd /tmp && find . -name '*.log' -exec rm -f {} +";
    const h = hints(cmd, "find: missing argument to `-exec'\nExit code 1 with no stderr.");
    assert.strictEqual(h.length, 1, JSON.stringify(h));
    assert.match(h[0], /terminator never reached find/);
    assert.doesNotMatch(h[0], /escaped the QUOTE/);
  });

  test("G3: correct `\\;` spelling still gets the fix if find complains", () => {
    const cmd = "find /tmp -name '*.js' -exec wc -c {} \\;";
    const got = _findExecTerminatorHint(cmd, 'find: -exec: no terminating ";" or "+"');
    assert.ok(got, "must fire on the complaint regardless of spelling");
    assert.match(got, /backslash then semicolon/);
  });

  test("G4: a `&&` chain that ran keeps its terminator fix and no chain claim", () => {
    const cmd = "cd /tmp && find . -maxdepth 1 -name '*.json' -exec cat {} \\\"; && echo done && ls -la";
    const h = hints(cmd, FIND_TAIL);
    assert.strictEqual(h.length, 1, JSON.stringify(h));
    assert.match(h[0], SPELLING);
    assert.doesNotMatch(h[0], CHAIN_CLAIM);
    assert.doesNotMatch(h[0], SEMI_CLAIM);
  });
});

describe("P3-150 — negative controls (one-way: never out-shout a real cause)", () => {
  test("N1: any other find failure is not this bug", () => {
    const cmd = "find /tmp -name '*.js' -exec wc -c {} \\;";
    assert.strictEqual(_findExecTerminatorHint(cmd, "find: /tmp: No such file or directory"), null);
  });

  test("N2: the message without `-exec` in the command is not this bug", () => {
    assert.strictEqual(_findExecTerminatorHint("ls -la", 'find: -exec: no terminating ";" or "+"'), null);
  });

  test("N3: non-string inputs never throw", () => {
    const cmd = "find /tmp -name '*.js' -exec wc -c {} \\;";
    assert.strictEqual(_findExecTerminatorHint(null, FIND_TAIL), null);
    assert.strictEqual(_findExecTerminatorHint(cmd, undefined), null);
  });

  test("N4: Windows keeps the PowerShell branch — no find hint there", () => {
    const h = shellPreflightHints(BAD_CMD, { platform: "win32" }, fail(BAD_CMD, FIND_TAIL));
    assert.ok(!h.some((x) => /terminator/.test(x)), JSON.stringify(h));
  });
});
