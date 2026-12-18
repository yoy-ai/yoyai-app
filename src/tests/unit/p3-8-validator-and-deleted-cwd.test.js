/**
 * [P3-8 2026-10-27 fleet audit] Two "tooling looks broken but isn't" classes
 * that wasted whole agent turns:
 *
 * 1. save_file → "Syntax validation FAILED — write BLOCKED" whose payload was
 *    literally `spawnSync node ENOENT`. The validator shelled out to a bare
 *    `node` with an inherited (GUI) PATH and no fallback, then reported the
 *    launch failure as a syntax error. The agent rewrote a perfectly good file
 *    until the turn died. A stock YOY user may have no node installed at all.
 *
 * 2. git_status → "spawnSync /bin/sh ENOENT". Node reports a deleted/absent
 *    `cwd` as ENOENT on the shell it was about to spawn, so a stale dirPath
 *    looked like a broken git install. Nothing in the message told the model
 *    which directory was gone or what to pass instead.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const { applyFileOpsMixin } = require("../../tool-handlers/file-ops-tools.js");
const { applyExecutorTailFamily } = require("../../tool-handlers/executor-tail-family.js");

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

function makeGitExecutor() {
  class FakeExecutor {}
  applyExecutorTailFamily(FakeExecutor, { _yoyPyBin: () => "python3" });
  return Object.create(FakeExecutor.prototype);
}

function withExecFileSyncError(code, message, fn) {
  const cp = require("child_process");
  const orig = cp.execFileSync;
  cp.execFileSync = () => {
    const e = new Error(message);
    e.code = code;
    throw e;
  };
  try {
    return fn();
  } finally {
    cp.execFileSync = orig;
  }
}

let tmpDir;
beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "p3-8-"));
});
afterEach(() => {
  // Bounded trail: a failed rmSync used to vanish, so a leaked tmp dir left no
  // trace in CI output. One line, capped, in the repo's existing warn format.
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch (e) {
    console.error("  ⚠ p3-8 tmp cleanup: " + String((e && e.message) || e).slice(0, 200));
  }
});

test("validator: missing node binary is reported as skipped, never as a syntax error", () => {
  const ex = makeFileExecutor(tmpDir);
  const target = path.join(tmpDir, "ok.js");
  const check = withExecFileSyncError("ENOENT", "spawnSync node ENOENT", () =>
    ex._validateSyntax(target, "const a = 1;\n"),
  );
  expect(check.valid).toBe(true);
  expect(check.skipped).toBe(true);
  expect(check.reason).toMatch(/node --check unavailable \(ENOENT\)/);
});

test("validator: a REAL syntax error is still a hard block", () => {
  const ex = makeFileExecutor(tmpDir);
  const target = path.join(tmpDir, "bad.js");
  const check = ex._validateSyntax(target, "const a = ;\n");
  expect(check.valid).toBe(false);
  expect(String(check.error)).toMatch(/SyntaxError|Unexpected token/);
});

test("save_file: writes the file and surfaces syntaxCheckSkipped when node is absent", async () => {
  const ex = makeFileExecutor(tmpDir);
  const target = path.join(tmpDir, "written.js");
  const r = await withExecFileSyncError("ENOENT", "spawnSync node ENOENT", () =>
    ex._writeFile(target, "module.exports = 1;\n"),
  );
  expect(r.success).toBe(true);
  expect(fs.readFileSync(target, "utf8")).toBe("module.exports = 1;\n");
  expect(r.syntaxCheckSkipped).toMatch(/syntax not verified/);
  expect(r.message).toMatch(/the file was written unchanged/);
});

test("save_file: no syntaxCheckSkipped key on the normal (validator present) path", async () => {
  const ex = makeFileExecutor(tmpDir);
  const target = path.join(tmpDir, "clean.js");
  const r = await ex._writeFile(target, "module.exports = 2;\n");
  expect(r.success).toBe(true);
  expect(r.syntaxCheckSkipped).toBeUndefined();
});

test("git_status: deleted cwd yields an actionable error instead of /bin/sh ENOENT", async () => {
  const ex = makeGitExecutor();
  const gone = path.join(tmpDir, "removed-worktree");
  const r = await ex._caseGitTestsFamily("git_status", { dirPath: gone });
  expect(r.success).toBe(false);
  expect(r.error).toMatch(/working directory does not exist/);
  expect(r.error).toMatch(/spawnSync \/bin\/sh ENOENT/);
  expect(r.error).toMatch(/pass it as dirPath/);
  expect(r.error).toContain(tmpDir); // nearest existing directory suggested
});

test("git_status: an existing directory still reaches git (no false guard trip)", async () => {
  const ex = makeGitExecutor();
  const r = await ex._caseGitTestsFamily("git_status", { dirPath: tmpDir });
  // tmpDir is not a repo → git exits non-zero, but the guard must NOT be what rejected us
  expect(r.error).not.toMatch(/working directory does not exist/);
});

test("git_log + git_diff + git_commit share the same guard", async () => {
  const ex = makeGitExecutor();
  const gone = path.join(tmpDir, "gone-dir");
  for (const tool of ["git_log", "git_diff", "git_commit"]) {
    const r = await ex._caseGitTestsFamily(tool, { dirPath: gone, message: "x" });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/working directory does not exist/);
  }
});
