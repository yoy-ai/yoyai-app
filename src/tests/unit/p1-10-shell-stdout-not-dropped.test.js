/**
 * p1-10-shell-stdout-not-dropped.test.js — [P1-10 2026-10-26]
 *
 * Fleet evidence (14h window, 2026-10-26): 25/140 failures resolved with a
 * bare "Command failed: <cmd>" because exit!=0 with EMPTY stderr threw stdout
 * away. Agents habitually run `cmd 2>&1`, so stderr merges into stdout — the
 * real traceback lived in stdout and vanished (blind-retry upstream; violates
 * the ZERO-silent-failures rule). Fixed: when stderr is empty, the failure
 * error surfaces the TAIL of stdout (tracebacks end with the actual error).
 *
 * Behavioral harness note: ToolExecutor.executeTool gates shell behind the
 * security config, so these tests call _caseDesktopCoreFamily directly (same
 * convention as shell-timeout-retry-guard.test.js P2-4).
 */

const os = require("os");
const path = require("path");
const fs = require("fs");
const { ToolExecutor } = require("../../tool-executor");

const SRC_PATH = path.join(__dirname, "../../tool-handlers/shell-exec-engine-family.js"); // [AME C592] runtime tests via ToolExecutor unaffected
const PY_FAIL = `python3 -c "import sys; print('Traceback (most recent call last):'); print('KeyError: 0'); sys.exit(1)" 2>&1`;
const PY_SILENT_EXIT = `python3 -c "import os; os._exit(3)"`;

// Single owner of the error-contract wording. The failure tests used to re-spell
// "[cmd]" and "Exit code N with no stderr." at every assertion site, so a wording
// change in shell-exec-engine-family.js meant editing each copy — and any copy
// nobody updated stayed green, guarding a message the engine no longer sends.
const CMD_MARK = "[cmd]";
const noStderr = (ec) => `Exit code ${ec} with no stderr.`;

// Single owner of the POSIX-only guard. Three tests hand-spelled
// test.skipIf(process.platform === "win32"); a fourth one that forgot it went
// red on the windows runner instead of being skipped, which reads like a
// product bug and is not one.
const POSIX_ONLY = test.skipIf(process.platform === "win32");

async function shell(args) {
  const ex = new ToolExecutor({ dataDir: path.join(os.tmpdir(), "p1-10-shell-t") });
  return ex._caseDesktopCoreFamily("shell_exec", { timeout: 15000, ...args });
}

// Single owner of "this is a shell failure, and its message still carries the
// command signature". Was hand-rolled as success===false + "[cmd]" in every test.
function expectCmdSignatureFailure(r) {
  expect(r.success).toBe(false);
  expect(r.error).toContain(CMD_MARK);
}

// Single owner of the 2026-09-12 stderr-first contract: when stderr is NOT
// empty the engine reports it verbatim, and the synthesized "Exit code N"
// fallback must stay out of the message. Was hand-copied as
// success===false + "[cmd]" + not.toContain("Exit code") at every stderr site,
// so a drifted copy stayed green while guarding a message shape that had moved.
function expectStderrFirst(r) {
  expectCmdSignatureFailure(r);
  expect(r.error).not.toContain("Exit code");
}

describe("P1-10 — shell_exec failure must not drop stdout when stderr is empty", () => {
  test("2>&1 failure surfaces the real traceback from stdout (was: bare 'Command failed')", async () => {
    const r = await shell({ command: PY_FAIL });
    expectCmdSignatureFailure(r);
    expect(r.error).toContain(noStderr(1));
    expect(r.error).toContain("KeyError: 0");
  });

  POSIX_ONLY(
    "stderr-empty failure with no output stays honest ('No output.')",
    async () => {
      const r = await shell({ command: PY_SILENT_EXIT });
      expectCmdSignatureFailure(r);
      expect(r.error).toContain(noStderr(3) + " No output.");
    },
  );

  POSIX_ONLY(
    "stderr-present failure keeps the 2026-09-12 contract (stderr first, no 'Exit code' prefix)",
    async () => {
      // stderr NOT redirected: exec reports it on the stderr channel
      // PORTABILITY (P1-11 2026-10-27): do NOT pin the coreutils wording. BSD `ls`
      // says "ls: <path>: No such file or directory", GNU says
      // "ls: cannot access '<path>': No such file or directory". Asserting the BSD
      // shape made this green on macOS and red on the ubuntu CI runner — the exact
      // "environment assumption" class that kept CI red for months (P1-6).
      const r = await shell({ command: "ls /definitely-not-here-p1-10" });
      expectStderrFirst(r);
      expect(r.error).toMatch(/^ls: /);
      expect(r.error).toContain("/definitely-not-here-p1-10");
    },
  );

  POSIX_ONLY(
    "stderr-present failure: deterministic marker stays first (no coreutils wording dependency)",
    async () => {
      const r = await shell({
        command: `node -e 'console.error("p1-10-stderr-marker"); process.exit(7)'`,
      });
      expectStderrFirst(r);
      expect(r.error.startsWith("p1-10-stderr-marker")).toBe(true);
      expect(r.error).not.toContain("No output");
    },
  );

  test("success path untouched (stdout passthrough)", async () => {
    const r = await shell({ command: "echo p1-10-ok" });
    expect(r.success).toBe(true);
    expect(String(r.stdout)).toContain("p1-10-ok");
  });

  test("source guard: the P1-10 branch exists and the old one-line fallback is gone", () => {
    const src = fs.readFileSync(SRC_PATH, "utf8");
    // Layout-independent on purpose. The negative pin used to be
    // `not.toContain(": _cmdFirstLine,\n              stderr: _realErr")`, i.e. it
    // counted 14 spaces of indentation: the repo's own prettier pre-commit hook
    // re-indents this file, and after any re-indent the old fallback could come
    // back with the guard still green (vacuous negative). Flattening whitespace
    // makes the pin describe the SHAPE of the returned object, not its layout.
    const flat = src.replace(/\s+/g, " ");
    expect(flat).toContain("[P1-10 2026-10-26]");
    expect(flat).toContain('" with no stderr."');
    expect(flat).not.toContain(": _cmdFirstLine, stderr: _realErr");
  });
});
