/**
 * P3-133 — "write it to a file first" was the answer to a traceback that had
 * already RUN.
 *
 * 4-day mirrored fleet audit (2026-10-31 04:40Z, 1,628 rows, four Mac agents):
 * `shell_exec | python traceback` is the loudest remaining class (172 rows), and
 * 59 of them ended with the generic line
 *
 *   "your inline script hit a syntax/runtime error — write it to a file first
 *    (save_file /tmp/task.py) then run `python3 /tmp/task.py`"
 *
 * The traceback underneath proves the body compiled and ran:
 *
 *   Fay 2026-10-27T22:30:15Z  `python3 -c "… subprocess.run(['pdftotext', …])"`
 *     → File "<string>", line 4 … FileNotFoundError: … 'pdftotext'
 *   Fay 2026-10-27T20:51:35Z  `python3 <<'EOF' … PdfReader(p) …`
 *     → File "<stdin>", line 17, in <module> … (pypdf refused the file)
 *   GraceRoy 2026-10-27T23:17:38Z  `… import Quartz, time …`
 *     → File "<string>", line 2 … ModuleNotFoundError: No module named 'Quartz'
 *
 * Re-saving a body that already ran cannot change an exception about its INPUT,
 * so the agent spends a turn on the copy and meets the same error (the P3-50 /
 * P3-57 / P3-65 rule: advice that contradicts the evidence sends the model away
 * from the offending line). Now the measured frame + the exception's own class
 * are named instead — and a genuine SyntaxError keeps the old line verbatim,
 * because there a file really is the fix.
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { attachShellHints, _inlineTracebackHit } = require(SRC);

const { MAC, hintsFor } = require("../helpers/shell-hint-harness.js");
const GEN = "your inline script hit a syntax/runtime error — write it to a file first";
const NEW = "the body COMPILED and RAN";

// ── real fleet row: `python3 -c` and a missing binary ──────────────────────
const ROW_C_FILE_NOT_FOUND = [
  "Traceback (most recent call last):",
  '  File "<string>", line 4, in <module>',
  "    out=subprocess.run(['pdftotext','-layout','data/sources/fsanz-322.pdf','-'],capture_output=True,text=True).stdout",
  '  File "/opt/homebrew/Cellar/python@3.14/3.14.7/Frameworks/Python.framework/Versions/3.14/lib/python3.14/subprocess.py", line 555, in run',
  "    with Popen(*popenargs, **kwargs) as process:",
  '  File "/opt/homebrew/Cellar/python@3.14/3.14.7/Frameworks/Python.framework/Versions/3.14/lib/python3.14/subprocess.py", line 1902, in _execute_child',
  "    raise child_exception_type(errno_num, err_msg, err_filename)",
  "FileNotFoundError: [Errno 2] No such file or directory: 'pdftotext'",
].join("\n");
const CMD_C = 'cd /Users/macmini1/YOY/Fay/workspace/projects/shopfitter/ame3 && python3 -c "\nimport subprocess"';

// ── real fleet row: heredoc, KeyError inside the agent's own helper ────────
const ROW_STDIN_KEYERROR = [
  "Traceback (most recent call last):",
  '  File "<stdin>", line 17, in <module>',
  '  File "<stdin>", line 5, in pdf_text',
  "KeyError: 'swa_anchor'",
].join("\n");
const CMD_HEREDOC = "cd /Users/macmini1/YOY/Fay/workspace/projects/shopfitter/ame3 && python3 << 'EOF'\nimport re\nEOF";

describe("P3-133 — a traceback that RAN is not a quoting problem", () => {
  it("_inlineTracebackHit names the inline line and the exception class", () => {
    const hit = _inlineTracebackHit(ROW_C_FILE_NOT_FOUND);
    assert.ok(hit, "expected an inline hit");
    assert.strictEqual(hit.kind, "string");
    assert.strictEqual(hit.line, 4);
    assert.strictEqual(hit.exc, "FileNotFoundError");
    assert.match(hit.msg, /pdftotext/);
  });

  it("`-c` row: names line 4 of the payload + the exception, not the re-save advice", () => {
    const h = hintsFor(ROW_C_FILE_NOT_FOUND, CMD_C);
    assert.ok(h.includes(NEW), `hint missing: ${h}`);
    assert.ok(h.includes("FileNotFoundError"), h);
    assert.ok(h.includes("`-c` payload"), h);
    assert.ok(h.includes("line 4"), h);
    assert.ok(!h.includes(GEN), `generic re-save line survived: ${h}`);
  });

  it("heredoc row: maps `<stdin>` line N onto the body the agent sent", () => {
    const h = hintsFor(ROW_STDIN_KEYERROR, CMD_HEREDOC);
    assert.ok(h.includes(NEW), h);
    assert.ok(h.includes("KeyError"), h);
    assert.ok(h.includes('File "<stdin>", line 5'), h); // deepest own frame, not line 17
    assert.ok(!h.includes(GEN), h);
  });

  it("ModuleNotFoundError row: the exception (not the transport) is the diagnosis", () => {
    const err = [
      "Traceback (most recent call last):",
      '  File "<string>", line 2, in <module>',
      "ModuleNotFoundError: No module named 'Quartz'",
    ].join("\n");
    const h = hintsFor(err, 'python3 -c "\nimport Quartz, time"');
    assert.ok(h.includes(NEW), h);
    assert.ok(h.includes("ModuleNotFoundError"), h);
    assert.ok(h.includes("Quartz"), h);
    assert.ok(!h.includes(GEN), h);
  });

  it("truncated tail still beats the re-save advice", () => {
    const err = [
      "Traceback (most recent call last):",
      '  File "<stdin>", line 6, in pdftext',
      '  File "/opt/homebrew/lib/python3.14/site-packages/pypdf/_page.py", line 1933, in _extract',
    ].join("\n");
    const h = hintsFor(err, CMD_HEREDOC);
    assert.ok(h.includes(NEW), h);
    assert.ok(h.includes("line 6"), h);
    assert.ok(h.includes("exception line at the END"), h);
    assert.ok(!h.includes(GEN), h);
  });

  it("a genuine SyntaxError keeps the old line verbatim (a file IS the fix there)", () => {
    const err = [
      "Traceback (most recent call last):",
      '  File "<string>", line 3',
      "    out=subprocess.run(['pdftotext' -layout]",
      "                                     ^",
      "SyntaxError: invalid syntax",
    ].join("\n");
    assert.strictEqual(_inlineTracebackHit(err), null);
    const h = hintsFor(err, CMD_C);
    assert.ok(h.includes(GEN), h);
    assert.ok(!h.includes(NEW), h);
  });

  it("a file-backed traceback keeps the P3-65 hint and gains nothing", () => {
    const err = [
      "Traceback (most recent call last):",
      '  File "/Users/macmini1/YOY/HugoDay/AME/c431-knife.py", line 52, in <module>',
      "AssertionError: P5a",
    ].join("\n");
    const h = hintsFor(err, "cd ~/YOY/HugoDay/AME && python3 c431-knife.py");
    assert.ok(h.includes("c431-knife.py"), h);
    assert.ok(!h.includes(NEW), h);
    assert.ok(!h.includes(GEN), h);
  });

  it("a stdin-FED FILE (`python3 - < script.py`) keeps the P3-57 hint", () => {
    const err = [
      "Traceback (most recent call last):",
      '  File "<stdin>", line 9, in <module>',
      "ValueError: unsupported format character 'm' (0x6d) at index 22",
    ].join("\n");
    const h = hintsFor(err, "ssh host 'wsl -u root python3 -' < /tmp/probe_beat444.py");
    assert.ok(h.includes("probe_beat444.py"), h);
    assert.ok(!h.includes(NEW), h);
  });

  it("a wrong-shape accessor keeps the P3-50 hint and gains nothing", () => {
    const err = [
      "Traceback (most recent call last):",
      '  File "<stdin>", line 7, in <module>',
      "AttributeError: 'float' object has no attribute 'get'",
    ].join("\n");
    const h = hintsFor(err, CMD_HEREDOC);
    assert.ok(!h.includes(NEW), h);
    assert.ok(!h.includes(GEN), h);
  });

  it("no traceback at all → neither line", () => {
    const h = hintsFor(
      "grep: src/main/main.js: No such file or directory",
      "cd ~/YOY/source && grep -n ai-engine src/main/main.js",
    );
    assert.ok(!h.includes(NEW), h);
    assert.ok(!h.includes(GEN), h);
  });

  it("successful runs are untouched", () => {
    const out = attachShellHints({ success: true, output: "ok" }, "echo ok", MAC);
    assert.strictEqual(out.output, "ok");
    assert.strictEqual(out.error, undefined);
  });
});
