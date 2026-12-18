/**
 * P3-105 — a script that WRITES ITSELF via a heredoc and then RUNS is proven to
 * have a working transport; say so, and diagnose the runtime error instead.
 *
 * Fleet evidence (2026-10-30, all six agent logs, 1200 rows replayed through
 * `attachShellHints`): the "most brittle shape" heredoc fallback fired on 27
 * rows and was provably false on 11 of them —
 *   9× `File "<path>", line N` python tracebacks naming the very file the
 *      heredoc had just written (the interpreter opened it, so every byte of
 *      the body arrived), and
 *   2× `"<path>": execution error: … (-1700)` from osascript (it compiled the
 *      file and threw at RUN time).
 * Both live rows are GraceRoy, 2026-10-30T02:30:28Z and 02:41:07Z: told to
 * `save_file` and re-send a body that had already executed, it repeated the
 * same -1700 shape 11 minutes later with a different script.
 *
 * Behaviour locks:
 *  1. -1700 (Can't convert types) is a RUNTIME coercion failure and gets its
 *     own diagnosis; the heredoc/`;`/`&&` leads are withdrawn for it.
 *  2. a traceback or an osascript runtime error that names the heredoc's own
 *     output file means "the body ran" — never "most brittle".
 *  3. an unproven heredoc row keeps today's softened advice (no new claim).
 *  4. nothing fires for unrelated failures.
 */
const assert = require("assert");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const { shellPreflightHints } = require(path.join(ROOT, "src/runtime/loop-engine/shell-preflight.js"));

const MAC = { platform: "darwin" };
const BRITTLE = "most brittle shape";

function hints(err, cmd) {
  return shellPreflightHints(cmd, MAC, err).join("\n");
}

// ── GraceRoy 2026-10-30T02:30:28.909Z (log args were cut at 1421 chars) ─────
const GRACE_JXA_CMD =
  "cat > /tmp/p12_verify_cells.js <<'EOF'\n" +
  "ObjC.import('stdlib')\n" +
  "function run(argv) {\n" +
  "  const se = Application('System Events')\n" +
  "  const proc = se.processes['Google Chrome']\n" +
  "  const fe = proc.attributes['AXFocusedUIElement'].value()\n" +
  "  return String(fe.attributes['AXRole'].value())\n" +
  "}\n" +
  "EOF\n" +
  "osascript -l JavaScript /tmp/p12_verify_cells.js";
const GRACE_JXA_ERR =
  "Exit code 1 with no stderr. Last output:\n" +
  "/tmp/p12_verify_cells.js: execution error: Error: Error: Can't convert types. (-1700)\n" +
  "[cmd] Command failed: cat > /tmp/p12_verify_cells.js <<'EOF'";

// ── GraceRoy 2026-10-28T12:35:13.462Z — AppleScript form of the same code ───
const GRACE_AS_CMD =
  'osascript -e \'tell application "Google Chrome"\n' +
  "  repeat with t in tabs of front window\n" +
  "    set out to out & (title of t) & linefeed\n" +
  "  end repeat\n" +
  "  return out\nend tell'";
const GRACE_AS_ERR =
  '240:245: execution error: Can’t make index of «class acTa» of window 1 of application "Google Chrome" into type Unicode text. (-1700)';

// ── Fay 2026-10-30T02:24:38.044Z — heredoc wrote the file, python ran it ────
const FAY_CMD =
  "cd /tmp && cat > deep_check.py <<'EOF'\n" +
  "import urllib.request\n" +
  "def get(u):\n" +
  "    return urllib.request.urlopen(u).status\n" +
  "EOF\n" +
  "python3 /tmp/deep_check.py";
const FAY_ERR =
  'Traceback (most recent call last):\n  File "/private/tmp/deep_check.py", line 7, in <module>\n' +
  '    h=get(BASE+p+"/")\n  File "/private/tmp/deep_check.py", line 5, in get\n' +
  "TimeoutError: timed out";

describe("P3-105 heredoc-written scripts: runtime proof beats the shape blame", () => {
  it("(-1700) on a JXA file the heredoc wrote: runtime coercion, not a transport problem", () => {
    const text = hints(GRACE_JXA_ERR, GRACE_JXA_CMD);
    assert.ok(!text.includes(BRITTLE), "the working heredoc is not blamed");
    assert.ok(!/save_file/.test(text), "re-sending the body cannot fix a runtime throw");
    assert.match(text, /RUN time/);
    assert.match(text, /-1700/);
    assert.match(text, /in JXA an AX attribute/, "JXA wording for a .js script");
    assert.match(text, /ObjC\.unwrap/);
  });

  it("(-1700) in AppleScript gets the AppleScript coercion advice, with the character offset", () => {
    const text = hints(GRACE_AS_ERR, GRACE_AS_CMD);
    assert.ok(!text.includes(BRITTLE));
    assert.match(text, /in AppleScript an implicit coercion/);
    assert.match(text, /CHARACTER 240/);
  });

  it("an osascript diagnosis owns the row: exactly one lead, and it is not the heredoc blame", () => {
    const all = shellPreflightHints(GRACE_JXA_CMD, MAC, GRACE_JXA_ERR);
    assert.strictEqual(all.length, 1, "the runtime diagnosis is the whole answer");
    assert.match(all[0], /osascript reached RUN time/);
    assert.ok(!all[0].includes(BRITTLE));
  });

  it("a traceback naming the heredoc's own file means the body ran — and it names that file", () => {
    const text = hints(FAY_ERR, FAY_CMD);
    assert.ok(!text.includes(BRITTLE), "was told 'most brittle' before this fix");
    assert.match(text, /heredoc body DID reach the interpreter/);
    assert.match(text, /`\/private\/tmp\/deep_check\.py` line 7/);
  });

  it("a relative heredoc target matches the absolute path in the traceback", () => {
    const cmd = "cd /tmp && cat > note.py <<'EOF'\nprint(1)\nEOF\npython3 note.py";
    const err = 'Traceback (most recent call last):\n  File "/tmp/note.py", line 3, in <module>';
    const text = hints(err, cmd);
    assert.match(text, /DID reach the interpreter/);
    assert.ok(!text.includes(BRITTLE));
  });

  it("`python3 - <<EOF` whose body dies in another file still proves the body ran", () => {
    // HugoDay 2026-10-28T22:23:44.917Z — the body ran a knife script and died
    // on an assertion inside it; the old fallback blamed the heredoc.
    const cmd =
      "cd /Users/macmini1/YOY/HugoDay/AME && python3 - <<'PYEOF'\n" +
      "src = open('c431-knife.py', encoding='utf-8').read()\n" +
      "PYEOF";
    const err =
      "Traceback (most recent call last):\n" +
      '  File "/Users/macmini1/YOY/HugoDay/AME/c431-knife.py", line 109, in <module>\n' +
      '    assert new_src.count(m) == 1, f"P7a: {m} still {new_src.count(m)}x in spb"\n' +
      "AssertionError: P7a: modeInstructions still 0x in spb (comment-only expected)";
    const text = hints(err, cmd);
    assert.ok(!text.includes(BRITTLE), "the body ran; the transport is not the story");
    assert.match(text, /heredoc body DID reach the interpreter/);
  });

  it("a heredoc piped into the interpreter keeps the `<stdin>` wording (P3-40 back-compat)", () => {
    const cmd = "cd /tmp && python3 - <<'EOF'\nprint(d['x'])\nEOF";
    const err = "Traceback (most recent call last):\n  File \"<stdin>\", line 2, in <module>\nKeyError: 'x'";
    const text = hints(err, cmd);
    assert.match(text, /`<stdin>` line 2/);
  });

  it("a traceback from a DIFFERENT file is not claimed as the heredoc's proof", () => {
    const cmd = "cat > /tmp/mine.py <<'EOF'\nprint(1)\nEOF\npython3 /tmp/someone_else.py";
    const err =
      'Traceback (most recent call last):\n  File "/tmp/someone_else.py", line 9, in <module>\nZeroDivisionError';
    const text = hints(err, cmd);
    assert.ok(!/DID reach the interpreter/.test(text), "the named file is not the one we wrote");
  });

  it("an unproven heredoc row is untouched: softened advice, no new claim", () => {
    const cmd = "cat > /tmp/kb5_030_write.py <<'PYEOF'\nprint(1)\nPYEOF";
    const text = hints("fatal: not a git repository (or any of the parent directories): .git", cmd);
    assert.match(text, /most brittle shape/);
    assert.ok(!/DID reach the interpreter/.test(text));
  });

  it("the relaxed `execution error:` entry does not fire on unrelated text", () => {
    assert.strictEqual(hints("grep: execution error: nothing here", "grep -r foo /tmp"), "");
    assert.strictEqual(hints("", "ls -la /tmp"), "");
  });
});
