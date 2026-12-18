/**
 * [P3-39 2026-10-28 fleet audit] save_file syntax blocks must name the defect.
 *
 * Fleet evidence (retained 200-row failure logs, 4 agents — Fay, Hugo, Brian,
 * GraceRoy, 7 rows): every `.py` refusal carried the identical 5-line payload,
 * because the validator kept `stderr.split("\n").slice(0, 5)`. The first five
 * lines of a `py_compile` traceback are py_compile's own plumbing:
 *
 *   Traceback (most recent call last):
 *     File ".../py_compile.py", line 144, in compile
 *       code = loader.source_to_code(source_bytes, dfile or file,
 *     File "<frozen importlib._bootstrap_external>", line 823, in source_to_code
 *     File "<frozen importlib._bootstrap>", line 491, in _call_with_frames_removed
 *
 * …while `SyntaxError: invalid syntax` + the offending source line + the caret
 * live at line 8+. 0 of the 7 payloads contained the substring `SyntaxError:`,
 * and the write was refused, so the agent's content was gone too. It guessed,
 * re-sent the whole file, and got blocked again — a pure white turn.
 *
 * Contract asserted here:
 *   1. a `.py` block names error class + line + the offending source line;
 *   2. no traceback plumbing, no `py_compile` internals, no `<frozen …>`;
 *   3. the throw-away `.syntaxcheck.<ext>` temp path never leaks (agent must
 *      not be told it wrote a file it never named);
 *   4. `.js` blocks keep node's file:line + caret but lose `at …` frames and
 *      the `Node.js vNN` footer;
 *   5. a validator that dies without output still yields a NON-EMPTY reason —
 *      a refusal with no cause is exactly the bug being fixed;
 *   6. valid files still write (no false block).
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const { applyFileOpsMixin } = require("../../tool-handlers/file-ops-tools.js");

function makeFileExecutor(dataDir) {
  class FakeExecutor {}
  applyFileOpsMixin(FakeExecutor);
  const inst = Object.create(FakeExecutor.prototype);
  inst.dataDir = dataDir;
  inst._checkFileSandbox = () => true;
  inst._normalizeLocalFilePath = (p) => p;
  inst._notifyFileSaved = async () => {};
  return inst;
}

let tmpDir;
beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "p3-39-"));
});
afterEach(() => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch (err) {
    // bounded: one message, no stack — a leaked tmpdir must be visible, not silent
    console.error("[p3-39] teardown rm failed:", err.message);
  }
});

test("py: block names the SyntaxError, the line and the offending source", () => {
  const ex = makeFileExecutor(tmpDir);
  const target = path.join(tmpDir, "broken.py");
  const check = ex._validateSyntax(target, "def f(:\n    pass\n");
  if (check.skipped) return; // no interpreter on this host — nothing to assert
  expect(check.valid).toBe(false);
  const msg = String(check.error);
  expect(msg).toMatch(/SyntaxError: /);
  expect(msg).toMatch(/line 1/);
  expect(msg).toMatch(/def f\(:/); // the source line the model must fix
  // …and none of the plumbing that used to fill the whole payload:
  expect(msg).not.toMatch(/py_compile/);
  expect(msg).not.toMatch(/<frozen/);
  expect(msg).not.toMatch(/Traceback/);
  expect(msg).not.toMatch(/source_to_code|_call_with_frames_removed/);
});

test("py: indentation errors are named as such", () => {
  const ex = makeFileExecutor(tmpDir);
  const check = ex._validateSyntax(path.join(tmpDir, "indent.py"), "def f():\npass\n");
  if (check.skipped) return;
  expect(check.valid).toBe(false);
  expect(String(check.error)).toMatch(/IndentationError: /);
  expect(String(check.error)).toMatch(/line 2/);
});

test("py: the .syntaxcheck temp path never leaks into the message", () => {
  const ex = makeFileExecutor(tmpDir);
  const check = ex._validateSyntax(path.join(tmpDir, "leak.py"), "x = (\n");
  if (check.skipped) return;
  expect(check.valid).toBe(false);
  expect(String(check.error)).not.toMatch(/syntaxcheck/);
});

test("js: keeps file:line + caret, drops node internals and the temp name", () => {
  const ex = makeFileExecutor(tmpDir);
  const target = path.join(tmpDir, "broken.js");
  const check = ex._validateSyntax(target, "const a = 1;\nfoo bar baz\n");
  expect(check.valid).toBe(false);
  const msg = String(check.error);
  expect(msg).toMatch(/broken\.js:2/);
  expect(msg).toMatch(/\^\^\^/);
  expect(msg).toMatch(/SyntaxError/);
  expect(msg).not.toMatch(/syntaxcheck/);
  expect(msg).not.toMatch(/^\s+at\s/m);
  expect(msg).not.toMatch(/Node\.js v\d/);
});

test("save_file: the refusal is actionable end-to-end and the file is NOT created", async () => {
  const ex = makeFileExecutor(tmpDir);
  const target = path.join(tmpDir, "rejected.py");
  const content = "def ok():\n    return 1\n\ndef broken(:\n    return 2\n";
  const r = await ex._writeFile(target, content);
  const pySkipped = String(r.error || "").match(/py_compile unavailable/);
  if (pySkipped) return;
  expect(r.success).toBe(false);
  expect(fs.existsSync(target)).toBe(false);
  expect(r.error).toMatch(/Syntax validation FAILED/);
  expect(r.error).toMatch(/SyntaxError: /);
  expect(r.error).toMatch(/line 4/);
  expect(r.error).toMatch(/def broken\(:/);
  expect(r.error).toMatch(/File was NOT modified/);
});

test("a validator that dies silently still produces a non-empty reason", () => {
  const cp = require("child_process");
  const orig = cp.execFileSync;
  cp.execFileSync = () => {
    const e = new Error("");
    e.status = 2;
    e.stderr = "";
    throw e;
  };
  try {
    const ex = makeFileExecutor(tmpDir);
    const check = ex._validateSyntax(path.join(tmpDir, "silent.js"), "const a = 1;\n");
    expect(check.valid).toBe(false);
    expect(String(check.error).trim().length).toBeGreaterThan(20);
    expect(String(check.error)).toMatch(/no detail|SyntaxError/);
  } finally {
    cp.execFileSync = orig;
  }
});

test("valid files are still written (no false block)", async () => {
  const ex = makeFileExecutor(tmpDir);
  const target = path.join(tmpDir, "good.js");
  const r = await ex._writeFile(target, "module.exports = 42;\n");
  expect(r.success).toBe(true);
  expect(fs.readFileSync(target, "utf8")).toBe("module.exports = 42;\n");
});
