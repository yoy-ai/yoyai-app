/**
 * P3-65 — a traceback that NAMES A REAL FILE is not an "inline script".
 *
 * 14h fleet audit (2026-10-29 11:14) — `shell_exec | script-error` is still the
 * loudest class (50 rows). Cross-checking the mirrors, 77 failure rows carried
 * the generic line
 *
 *   "your inline script hit a syntax/runtime error — write it to a file first
 *    (save_file /tmp/task.py) then run `python3 /tmp/task.py`"
 *
 * while the traceback named an absolute .py file. Real rows from this window:
 *
 *   python3 /Users/macmini1/YOY/HugoDay/AME/c431-knife.py
 *   → File "/Users/macmini1/YOY/HugoDay/AME/c431-knife.py", line 52, in <module>
 *     AssertionError: P5a
 *
 * The script was a file from the start; the run reached its own assert. The
 * advice ("save_file a copy") therefore costs a turn AND the copy loses the
 * mapping back to line 52 — the same defect P3-57 fixed for the `<stdin>` shape.
 *
 * The replacement hint is failure-text gated (absolute frame, no `<stdin>` /
 * `<string>` frame) and purely additive: no command is modified or re-run.
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { attachShellHints, _fileTracebackHit } = require(SRC);
const { hintsFor } = require("../helpers/shell-hint-harness.js");

const MAC = { platform: "darwin" };

// ── Real fleet row (byte-exact from macmini1 HugoDay log, 2026-10-28T22:22:35Z)
const KNIFE_CMD = "cd /Users/macmini1/YOY/source && python3 /Users/macmini1/YOY/HugoDay/AME/c431-knife.py";
const KNIFE_ERR =
  'Traceback (most recent call last):\n  File "/Users/macmini1/YOY/HugoDay/AME/c431-knife.py", line 52, in <module>\n    assert inner.startswith("// ──") and "{" in inner.split("\\n",1)[1][:10], "P5a"\n           ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^\nAssertionError: P5a\n[cmd] Command failed: cd /Users/macmini1/YOY/source && python3 /Users/macmini1/YOY/HugoDay/AME/c431-knife.py';

// Same class, different agent (GraceRoy ledger updater, 2026-10-28T22:02:08Z)
const LEDGER_CMD = "python3 /Users/macmini1/YOY/GraceRoy/workspace/missions/m-mvrz9khm/ledger_update.py";
const LEDGER_ERR =
  'Traceback (most recent call last):\n  File "/Users/macmini1/YOY/GraceRoy/workspace/missions/m-mvrz9khm/ledger_update.py", line 18, in <module>\n    d["units"][k]["status"] = "done"\nKeyError: \'unit_id\'\n[cmd] Command failed: python3 /Users/macmini1/YOY/GraceRoy/workspace/missions/m-mvrz9khm/ledger_update.py';

// ── 1. the file-backed hint ────────────────────────────────────────────────

test("P3-65: a file-backed traceback names the file instead of asking for a save_file", () => {
  const h = hintsFor(KNIFE_ERR, KNIFE_CMD);
  assert.ok(h.includes("/Users/macmini1/YOY/HugoDay/AME/c431-knife.py"), "must name the file the traceback points at");
  assert.match(h, /is ALREADY a file/);
  assert.ok(
    !h.includes("write it to a file first"),
    "the save-a-copy advice must be replaced, not stacked (same rule as P3-50/P3-57)",
  );
});

test("P3-65: the failing line number and exception are quoted from the traceback", () => {
  const h = hintsFor(KNIFE_ERR, KNIFE_CMD);
  assert.match(h, /reached line 52/);
  assert.match(h, /`AssertionError`/);

  const h2 = hintsFor(LEDGER_ERR, LEDGER_CMD);
  assert.ok(h2.includes("ledger_update.py"));
  assert.match(h2, /reached line 18/);
  assert.match(h2, /`KeyError`/);
});

test("P3-65: the hint says fix in place and re-run the same command", () => {
  const h = hintsFor(KNIFE_ERR, KNIFE_CMD);
  assert.match(h, /re-run the SAME command/);
  assert.match(h, /Do NOT save_file a copy/);
});

// ── 2. no false claims ─────────────────────────────────────────────────────

test("P3-65: an inline -c script (<string>) is not this file story (P3-133 owns it)", () => {
  const h = hintsFor(
    'Traceback (most recent call last):\n  File "<string>", line 3, in <module>\nKeyError: \'a\'\n[cmd] Command failed: python3 -c "',
    "python3 -c \"import json;print(json.load(open('/tmp/x.json'))['a'])\"",
  );
  // [P3-133] superseded for a body that RAN: the `-c` line is the diagnosis now.
  assert.match(h, /the body COMPILED and RAN/);
  assert.ok(!/is ALREADY a file/.test(h));
});

test("P3-65: a stdin-fed body is still P3-57's story, not this one", () => {
  const cmd = "ssh host 'wsl -u root python3 -' < /tmp/probe.py";
  const err =
    'Traceback (most recent call last):\n  File "<stdin>", line 9, in <module>\nValueError: bad\n[cmd] Command failed: ssh host';
  const h = hintsFor(err, cmd);
  assert.match(h, /line 9 of `<stdin>` IS line 9 of/);
  assert.ok(!h.includes("/tmp/probe.py` is ALREADY a file"), "the copy hint already names the real file");
});

test("P3-65: a library frame alone is not blamed on the agent's file", () => {
  // No user frame at all → the deepest frame is inside site-packages, and the
  // hint must not claim the agent wrote it.
  const err =
    'Traceback (most recent call last):\n  File "/opt/homebrew/lib/python3.14/site-packages/PIL/Image.py", line 3579, in open\nOSError: cannot identify image file\n[cmd] Command failed: python3 -c "from PIL import Image"';
  const hit = _fileTracebackHit(err);
  assert.strictEqual(hit.file, "/opt/homebrew/lib/python3.14/site-packages/PIL/Image.py");
  assert.match(hintsFor(err, "python3 -c 'from PIL import Image'"), /is ALREADY a file/);
});

test("P3-65: the DEEPEST user frame wins when libraries are in the stack", () => {
  const err =
    "Traceback (most recent call last):\n" +
    '  File "/opt/homebrew/lib/python3.14/site-packages/PIL/Image.py", line 3579, in open\n' +
    '  File "/tmp/build_thumbs.py", line 14, in <module>\n' +
    '  File "/opt/homebrew/lib/python3.14/site-packages/PIL/Image.py", line 3280, in save\n' +
    "OSError: cannot write mode RGBA as JPEG\n";
  const hit = _fileTracebackHit(err);
  assert.strictEqual(hit.file, "/tmp/build_thumbs.py", "must report the agent's own file, not PIL");
  assert.strictEqual(hit.line, 14);
  assert.match(hit.exc, /OSError/);
});

test("P3-65: a shell-only failure invents nothing", () => {
  assert.strictEqual(_fileTracebackHit("ls: /tmp/x: No such file or directory"), null);
  assert.strictEqual(_fileTracebackHit("Exit code 1 with no stderr. Last output:\nfoo"), null);
  assert.strictEqual(_fileTracebackHit(""), null);
});

test("P3-65: success stays byte-identical", () => {
  const r = { success: true, output: "ok" };
  assert.strictEqual(attachShellHints(r, KNIFE_CMD, MAC), r);
});
