/**
 * [P3-106 2026-10-30] `syntax error near unexpected token` — read the token.
 *
 * Fleet evidence: 1,200 mirrored failure rows (6 agents, 2026-10-26..30) contain
 * 17 rows from 4 agents with this string, and EVERY one got a `;`/`&&` shape
 * claim ("multi-statement lines are unreliable … split into ONE command per
 * call"). That claim is false for this class: bash exits 2 at PARSE time and
 * executes nothing, so there is no partial run to explain and no transport
 * problem. Measured on this box 2026-10-30:
 *   bash -c 'echo A; [print("x") ]; echo B'        → syntax error, no `A` printed
 *   bash -c 'echo hi > f { echo RC=$?; }'          → syntax error near `}`
 *   bash -c 'for d in /tmp /var 2>/dev/null; do …' → syntax error near `2`
 *
 * The commands below are the real recorded ones (byte-for-byte where quoted).
 */
const {
  shellPreflightHints,
  _bashSyntaxTokenHint,
  _isPythonStatement,
  _topLevelSegments,
} = require("../../runtime/loop-engine/shell-preflight.js");
const { shellHint, pythonInShellHint } = require("../../runtime/shell-hints.js");

const DARWIN = { platform: "darwin" };

/** GraceRoy 2026-10-30T03:29:21.233Z — the row that opened this item. */
const GRACE_CMD =
  "python3 -c \"import json,os,time; d=json.load(open('/tmp/pm_relay_lock_2810')); " +
  "age=int(time.time()-os.path.getmtime('/tmp/pm_relay_lock_2810')); " +
  "print(f'age_sec={age} fresh={age<720}')\"; [print('---') ] && " +
  "tail -4 /Users/macmini1/YOY/GraceRoy/workspace/missions/m-mvrz9khm/journal.jsonl > /tmp/p12_journal_tail.txt && " +
  "wc -l /tmp/p12_journal_tail.txt";
const GRACE_ERR =
  "/bin/bash: -c: line 0: syntax error near unexpected token `'---''\n" +
  "/bin/bash: -c: line 0: `" +
  GRACE_CMD +
  "'\n[cmd] Command failed: python3 -c \"import json,os,time; d=json.load(open('/tmp/pm_re";

describe("P3-106 a Python statement left at shell level (GraceRoy 03:29:21Z)", () => {
  test("the hint names the segment, the token and the offset — and says nothing ran", () => {
    const hints = shellPreflightHints(GRACE_CMD, DARWIN, GRACE_ERR);
    expect(hints.length).toBeGreaterThan(0);
    const h = hints.join(" ");
    expect(h).toMatch(/never RAN/);
    expect(h).toMatch(/parse time/);
    // the named segment and the token bash actually reported
    expect(h).toContain("[print('---') ]");
    expect(h).toContain("`'---'`");
    expect(h).toMatch(/offset \d+/);
    // the diagnosis, and the repair
    expect(h).toMatch(/PYTHON, not shell/);
    expect(h).toMatch(/echo '---'/);
    expect(h).toMatch(/save_file/);
  });

  test("the withdrawn claims stay withdrawn (they were the wrong lead)", () => {
    const h = shellPreflightHints(GRACE_CMD, DARWIN, GRACE_ERR).join(" ");
    expect(h).not.toMatch(/multi-statement lines are unreliable/);
    expect(h).not.toMatch(/ANY failing step fails the whole chain/);
    expect(h).not.toMatch(/DID run/);
  });

  test("the class hint no longer claims python was piped into a shell", () => {
    // before P3-106 this returned the `bash -s` transport speech, which is
    // false here: nothing was piped anywhere, the line was simply invalid.
    expect(pythonInShellHint(GRACE_ERR)).toBeNull();
    expect(shellHint(GRACE_ERR, "")).toBeNull();
  });
});

describe("P3-106 the other measured shapes", () => {
  test("redirect inside a `for … in` word list (HugoDay 2026-10-27T22:26:19Z)", () => {
    const cmd =
      'echo "=== CRASH LOGS ==="; for d in ~/YOY/HugoDay ~/YOY/EricChan-Data ~/YOY/Brian 2>/dev/null; do echo "$d"; done';
    const err = "/bin/bash: -c: line 0: syntax error near unexpected token `2'\n/bin/bash: -c: line 0: `" + cmd + "'";
    const h = shellPreflightHints(cmd, DARWIN, err).join(" ");
    expect(h).toMatch(/WORD LIST/);
    expect(h).toMatch(/INSIDE the body/);
    expect(h).toMatch(/never RAN/);
  });

  test("brace group with no separator before it (David 2026-10-27T22:41:33Z)", () => {
    const cmd = "./scripts/w250-d18-stall.sh > /tmp/d18.out 2>&1 { echo RC=$? ; } ; tail -15 /tmp/d18.out";
    const err = "/bin/bash: -c: line 0: syntax error near unexpected token `}'\n/bin/bash: -c: line 0: `" + cmd + "'";
    const h = shellPreflightHints(cmd, DARWIN, err).join(" ");
    expect(h).toMatch(/brace GROUP/);
    expect(h).toMatch(/BEFORE the `\{`/);
  });

  test("a stray `)` from a copy-paste (GraceRoy 2026-10-27T16:25:30Z)", () => {
    const cmd = "python3 -c \"\nprint(1)\n\"; echo '=====SEARCH====='); ";
    const err =
      "/bin/bash: -c: line 3: syntax error near unexpected token `)'\n/bin/bash: -c: line 3: `\"; echo '=====SEARCH====='); '";
    const h = shellPreflightHints(cmd, DARWIN, err).join(" ");
    expect(h).toMatch(/stray `\)`/);
    expect(h).toMatch(/never RAN/);
    expect(h).not.toMatch(/multi-statement lines are unreliable/);
  });

  test("the unclassified tail still names the token and kills the myths", () => {
    const cmd = "ls -la | if [ -f x ] then echo; fi";
    const err = "/bin/bash: -c: line 0: syntax error near unexpected token `fi'\n/bin/bash: -c: line 0: `" + cmd + "'";
    const h = shellPreflightHints(cmd, DARWIN, err).join(" ");
    expect(h).toContain("`fi`");
    expect(h).toMatch(/never RAN/);
    expect(h).toMatch(/Splitting the call into several does not help/);
  });

  test("nothing ran ⇒ the P3-63 `DID run` catch-all must not fire", () => {
    const cmd = "echo A; [print('x') ]";
    const err =
      "/bin/bash: -c: line 0: syntax error near unexpected token `'x''\n/bin/bash: Exit code 2 with no stderr. Last output:\nA\n";
    const h = shellPreflightHints(cmd, DARWIN, err).join(" ");
    expect(h).toMatch(/never RAN/);
    expect(h).not.toMatch(/DID run/);
  });
});

describe("P3-106 detector precision — legitimate shell is never re-labelled", () => {
  test.each([
    "[ -f /tmp/x ] && echo yes",
    '[ "$a" = "$b" ]',
    "for x in a b; do echo $x; done",
    "FOO=bar ./run.sh",
    "ls -la /tmp",
    'grep -c "import foo" file.py',
    "if [ -f x ]; then echo y; fi",
    'python3 -c "import json; print(len(json))"',
  ])("%s is shell", (s) => {
    expect(_isPythonStatement(s)).toBe(false);
  });

  test.each([
    "[print('---') ]",
    "print(f'age={age}')",
    "import json",
    "from os import path",
    "def f(x):",
    "for i in range(3):",
    "if x == 1:",
    "imgs = re.findall(r'x', body)",
    "d = json.load(f)",
  ])("%s is python", (s) => {
    expect(_isPythonStatement(s)).toBe(true);
  });

  test("segments respect quotes, so a quoted `;` does not split", () => {
    const segs = _topLevelSegments("echo 'a;b'; ls -la");
    expect(segs.map((s) => s.text)).toEqual(["echo 'a;b'", "ls -la"]);
    expect(segs[1].start).toBe(12);
  });

  test("no `unexpected token` in the failure ⇒ null (this rule never guesses)", () => {
    expect(_bashSyntaxTokenHint("echo hi", "Exit code 1 with no stderr.")).toBeNull();
    expect(shellPreflightHints("echo hi", DARWIN, "Exit code 1 with no stderr.").join(" ")).not.toMatch(/never RAN/);
  });
});

describe("P3-106 does not break the neighbouring P3-36 transport cases", () => {
  test("printf of Python into `bash -s` keeps the python3-stdin advice", () => {
    const err =
      "bash: line 1: import: command not found\r\nbash: line 2: base: command not found\r\nbash: line 4: try:: command not found\r\n";
    expect(shellHint(err, "")).toMatch(/python3 - < /);
  });

  test('inline `python3 -c "…"` re-parsed by the shell keeps the /tmp/step.py advice', () => {
    const err =
      "bash: -c: line 1: syntax error near unexpected token `('\r\n" +
      'bash: -c: line 1: `python3 -c "import json; lines=[l for l in open(x)]"\'\r\n';
    expect(shellHint(err, "")).toMatch(/\/tmp\/step\.py/);
  });

  test("heredoc failures keep their own verdict (this rule stands down)", () => {
    const cmd = "osascript << 'EOF'\ntell application \"X\" to activate\nEOF";
    const err = "Exit code 1 with no stderr. Last output:\n";
    expect(_bashSyntaxTokenHint(cmd, err)).toBeNull();
  });
});
