/**
 * P3-57 — the script was ALREADY a file, and the hint told it to save a copy.
 *
 * 12h fleet audit (2026-10-29 07:30) — `shell_exec | script-error` is the loudest
 * class (43 rows). Six of them are ONE shape, all from Eric, all on the same lane:
 *
 *   ssh … 'wsl -u root python3 -' < /…/osworld_sync/probe_beat444.py
 *   → Traceback … File "<stdin>", line 9, in <module>
 *     ValueError: unsupported format character 'm' (0x6d) at index 22
 *
 * The body is a real workspace file. Feeding it on stdin makes the interpreter
 * call it `<stdin>`, so the traceback carries no path — and the hint the agent
 * got was "your inline script hit a syntax/runtime error — write it to a file
 * first (save_file /tmp/task.py)". That is advice to copy a file it already had,
 * and the copy loses the only mapping back to the broken line. Five of the six
 * rows are the SAME `%`-format trap ('y' ×4, 'm' ×1): one undiagnosed line,
 * one turn per retry, on the agent with the most failures in the window.
 *
 * Two additive, failure-text-gated hints:
 *   1. name the real file and map `<stdin>` line N → line N of that file,
 *      and forbid the copy ("Do NOT save_file a copy").
 *   2. when the failure is `unsupported format character`, state the actual rule
 *      (`%y`/`%m` are strftime codes, not %-conversions) instead of "re-save".
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { attachShellHints, _stdinScriptSource, _pyFormatCharHint } = require(SRC);
const { hintsFor } = require("../helpers/shell-hint-harness.js");

const MAC = { platform: "darwin" };

// ── Real fleet rows (byte-exact from /tmp/yoylogs0729/Eric.jsonl) ───────────
const E444_CMD =
  "ssh -o ConnectTimeout=8 yoy_win_r1 'wsl -u root python3 -' < /Users/macmini1/YOY/Eric/workspace/projects/osworld_sync/probe_beat444.py 2>&1";
const E444_ERR =
  "Exit code 1 with no stderr. Last output:\nNOW= 2026-10-29 04:21:51\n--- files ---\nTraceback (most recent call last):\n  File \"<stdin>\", line 9, in <module>\nValueError: unsupported format character 'm' (0x6d) at index 22\n[cmd] Command failed: ssh -o ConnectTimeout=8 yoy_win_r1 'wsl -u root python3 -' < /Users/macmini1/YOY/Eric/workspace/projects";

const E360B_CMD =
  "ssh -o ConnectTimeout=8 yoy_win_r1 'wsl -u root python3 -' < /Users/macmini1/YOY/Eric/workspace/projects/osworld_sync/probe_beat360b.py";
const E360B_ERR =
  "Traceback (most recent call last):\n  File \"<stdin>\", line 15, in <module>\nValueError: unsupported format character 'y' (0x79) at index 9\n[cmd] Command failed: ssh -o ConnectTimeout=8 yoy_win_r1 'wsl -u root python3 -' < /Users/macmini1/YOY/Eric/workspace/projects";

const BASH_S_CMD =
  'ssh -o ConnectTimeout=15 yoy_win_r1 "wsl -d Ubuntu-24.04 bash -s" < /Users/macmini1/YOY/Eric/workspace/projects/osworld_sync/p0_patch_beat378.sh';
const BASH_S_ERR =
  'Traceback (most recent call last):\n  File "<stdin>", line 74, in <module>\nAssertionError: P3 anchor fail: 0\n[cmd] Command failed: ssh -o ConnectTimeout=15 yoy_win_r1 "wsl -d Ubuntu-24.04 bash -s" < /Users/macmini1/YOY/Eric/workspace/projects';

// ── Negative controls: shapes that must NOT be blamed on a missing file ─────
// (a) heredoc body — no file exists; P3-40's verdict owns this row.
const HEREDOC_CMD = "cd /tmp && python3 - <<'EOF'\nimport json\nprint(json.load(open('x')))\nEOF";
const HEREDOC_ERR =
  "Traceback (most recent call last):\n  File \"<stdin>\", line 6, in <module>\nKeyError: 'a'\n[cmd] Command failed: cd /tmp && python3 - <<'EOF'";

// (b) inline -c script — genuinely inline, the generic advice is still right.
const INLINE_CMD = "cd /tmp && python3 -c \"\nimport json\nprint(json.load(open('x'))['a'])\"";
const INLINE_ERR =
  'Traceback (most recent call last):\n  File "<string>", line 3, in <module>\nKeyError: \'a\'\n[cmd] Command failed: python3 -c "';

// (c) a real file run normally — P3-50/P3-57's generic contract must survive.
// [P3-65] …but only when the traceback proves the body was NOT a file. A frame
// with an absolute path now names the file+line instead of advising a copy.
const FILE_CMD = "python3 /tmp/pingpong.py";
const FILE_ERR =
  'Traceback (most recent call last):\n  File "/tmp/pingpong.py", line 35, in <module>\n    for b in run(seq): counts[b]+=1\nIndexError: list index out of range\n[cmd] Command failed: python3 /tmp/pingpong.py';

// ── 1. the real-file hint ───────────────────────────────────────────────────

test("P3-57: a stdin-fed script names the real file instead of asking for a copy", () => {
  const h = hintsFor(E444_ERR, E444_CMD);
  assert.ok(
    h.includes("/Users/macmini1/YOY/Eric/workspace/projects/osworld_sync/probe_beat444.py"),
    "must name the file the body actually came from",
  );
  assert.match(h, /is ALREADY a file/, "must say the script is already a file");
  assert.match(h, /Do NOT save_file a copy/, "must forbid saving a copy");
  assert.ok(
    !h.includes("write it to a file first"),
    "the copy-a-file-you-already-have advice must be replaced, not stacked",
  );
});

test("P3-57: `<stdin>` line N is mapped onto line N of that file", () => {
  const h = hintsFor(E444_ERR, E444_CMD);
  assert.match(h, /line 9 of `<stdin>` IS line 9 of/, "line must be mapped, not dropped");
  const h2 = hintsFor(E360B_ERR, E360B_CMD);
  assert.match(h2, /line 15 of `<stdin>` IS line 15 of/);
  assert.ok(h2.includes("probe_beat360b.py"));
});

test("P3-57: `bash -s < script.sh` is the same class", () => {
  const h = hintsFor(BASH_S_ERR, BASH_S_CMD);
  assert.ok(h.includes("p0_patch_beat378.sh"));
  assert.match(h, /piped into `bash` on stdin/);
  assert.match(h, /line 74 of `<stdin>` IS line 74 of/);
});

test("P3-57: the hint tells it to edit in place and re-run the same command", () => {
  const h = hintsFor(E444_ERR, E444_CMD);
  assert.match(h, /patch_source_file/);
  assert.match(h, /re-run the SAME command/);
});

// ── 2. the %-format diagnosis ──────────────────────────────────────────────

test("P3-57: `unsupported format character` gets the real rule, not 're-save'", () => {
  const h = hintsFor(E444_ERR, E444_CMD);
  assert.match(h, /%-formatted/);
  assert.match(h, /strftime codes, not %-conversions/);
  assert.match(h, /strftime\('…%y-%m…'\)/);
  assert.match(h, /%%.*literal percent/s);
});

test("P3-57: the offending character and index are quoted from the traceback", () => {
  const h = hintsFor(E360B_ERR, E360B_CMD);
  assert.match(h, /`unsupported format character 'y'`/);
  assert.match(h, /index 9/);
});

test("P3-57: a %-format failure with no stdin file still gets the diagnosis", () => {
  const h = hintsFor(
    'Traceback (most recent call last):\n  File "<string>", line 2, in <module>\nValueError: unsupported format character \'y\' (0x79) at index 6\n[cmd] Command failed: python3 -c "',
    "python3 -c \"print('NOW= %y' % ('x',))\"",
  );
  assert.match(h, /strftime codes, not %-conversions/);
  // the generic line would be noise next to a exact diagnosis
  assert.ok(!h.includes("write it to a file first"));
});

// ── 3. no false claims ─────────────────────────────────────────────────────

test("P3-57: a heredoc body is not called a missing file", () => {
  const h = hintsFor(HEREDOC_ERR, HEREDOC_CMD);
  assert.match(h, /DID reach the interpreter/, "P3-40 verdict must survive");
  assert.ok(!/is ALREADY a file/.test(h), "a heredoc is not a file");
});

test("P3-57: an inline -c script is not called a file (P3-133 names its line)", () => {
  const h = hintsFor(INLINE_ERR, INLINE_CMD);
  // [P3-133] superseded for a body that RAN: the `-c` line is the diagnosis now.
  assert.match(h, /the body COMPILED and RAN/);
  assert.ok(!/is ALREADY a file/.test(h));
});

test("P3-57: a normal script run is not given the stdin-file story", () => {
  const h = hintsFor(FILE_ERR, FILE_CMD);
  // [P3-65] superseded: the real file is named, but the `<stdin>` copy story is not.
  assert.ok(!/piped into `python3?` on stdin/.test(h), "P3-65 is the file-backed story");
  assert.ok(!h.includes("write it to a file first"), "a file-backed traceback must not be told to save a file");
  assert.match(h, /\/tmp\/pingpong\.py` is ALREADY a file/);
});

test("P3-57: a redirect WITHOUT proof the body ran invents nothing", () => {
  const h = hintsFor(
    "cp: /private/tmp/nope.py: Permission denied",
    "cp /tmp/x.py /tmp/nope.py; python3 - < /private/tmp/nope.py",
  );
  assert.ok(!/is ALREADY a file/.test(h), "a redirect alone is not evidence");
});

test("P3-57: success stays byte-identical", () => {
  const r = { success: true, output: "ok" };
  assert.strictEqual(attachShellHints(r, E444_CMD, MAC), r);
});

test("P3-57: detector helpers return null on unrelated input", () => {
  assert.strictEqual(_stdinScriptSource("python3 -m pytest tests"), null);
  assert.strictEqual(_stdinScriptSource("python3 -c 'print(1)'"), null);
  assert.strictEqual(_stdinScriptSource("python3 - <<'EOF'\nprint(1)\nEOF"), null);
  assert.strictEqual(_stdinScriptSource("ls -la"), null);
  assert.ok(_stdinScriptSource(E444_CMD));
  assert.strictEqual(_pyFormatCharHint("ValueError: invalid literal for int()"), null);
});
