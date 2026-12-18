/**
 * [P3-16 2026-10-27 fleet audit] The shell command in the wrong parameter.
 *
 * Real record (DavidParker, 14h window):
 *   shell_exec { path: "find /Users/…/source -name \"file-ops-tools.js\" -not -path …" }
 * → "command field is empty", and the model spent a turn re-deriving a call it
 * had already made correctly. The intent was never ambiguous; only the key was.
 *
 * Two things are pinned here:
 *  1. recovery fires on a command-shaped string in another parameter, runs it,
 *     and says which key it came from (no silent lucky success)
 *  2. recovery REFUSES anything ambiguous — a path must never execute. A false
 *     positive here would run a filename as a command.
 */
const { recoverCommand, _looksLikeCommand } = require("../../runtime/shell-args.js");

describe("P3-16 shell command in the wrong parameter", () => {
  describe("looks like a command", () => {
    test("the exact fleet record (find with -name trap)", () => {
      const args = { path: 'find /Users/x/YOY/source -name "file-ops-tools.js" -not -path "*/node_modules/*"' };
      const r = recoverCommand(args);
      expect(r).not.toBeNull();
      expect(r.fromKey).toBe("path");
      expect(r.command).toMatch(/^find /);
    });

    test("metacharacters are decisive even with an unknown head word", () => {
      expect(_looksLikeCommand("somebinary --flag | head -3")).toBe(true);
      expect(_looksLikeCommand("cd /tmp && ls")).toBe(true);
    });

    test("a plain file path is NOT a command", () => {
      expect(_looksLikeCommand("/Users/x/YOY/source/src/main.js")).toBe(false);
      expect(_looksLikeCommand("src/tools/safari-actions.js")).toBe(false);
      expect(_looksLikeCommand("main.js")).toBe(false);
    });

    test("a path with spaces is still not a command (no head word, no metachar)", () => {
      expect(_looksLikeCommand("/Users/x/My Documents/report final.md")).toBe(false);
    });

    test("a bare token is never promoted", () => {
      expect(_looksLikeCommand("find")).toBe(false);
      expect(_looksLikeCommand("git")).toBe(false);
    });
  });

  describe("recoverCommand", () => {
    test("does nothing when command is already present", () => {
      expect(recoverCommand({ command: "ls -la" })).toBeNull();
      expect(recoverCommand({ cmd: "ls -la" })).toBeNull();
    });

    test("prefers a likely key over an unrelated arg", () => {
      const r = recoverCommand({ dirPath: "grep -rn TODO src", note: "just a note with spaces" });
      expect(r.fromKey).toBe("dirPath");
      expect(r.command).toBe("grep -rn TODO src");
    });

    test("refuses when two args both look like commands (intent unknown)", () => {
      const r = recoverCommand({ a1: "ls -la /tmp", a2: "git status --short" });
      expect(r).toBeNull();
    });

    test("empty / junk args never throw or invent a command", () => {
      expect(recoverCommand(null)).toBeNull();
      expect(recoverCommand({})).toBeNull();
      expect(recoverCommand({ path: "" })).toBeNull();
      expect(recoverCommand({ path: 42 })).toBeNull();
    });
  });
});

// ── end-to-end: the recovered command really runs, and says so ────────────────
const { ToolExecutor } = require("../../tool-executor.js");

// lockedMode defaults to ON when security is absent → shell would be blocked
// before the dispatch ever sees args. Grant only what these tests need.
const _mkEx = () =>
  new ToolExecutor({
    loadConfig: () => ({ security: { lockedMode: false, shell: true, fileAccess: true } }),
  });

// one owner for "reach shell_exec with these args". The three tests below differ
// only in their args and assertions; every hand-copied executor + dispatch pair
// was three places to drift.
const _shell = (args) => _mkEx()._executeToolCore("shell_exec", args);

describe("P3-16 end-to-end shell_exec", () => {
  test.skipIf(process.platform === "win32")(
    // TODO(windows-variant): unix shell semantics — needs Windows harness variant (Ivan/Jason lane, flagged to Charles)
    "command in `path` runs, result carries note + ranFromArg",
    async () => {
      const r = await _shell({ path: 'find /tmp -maxdepth 0 -name "tmp"' });
      expect(r.success).toBe(true);
      expect(String(r.stdout || "")).toMatch(/\/tmp/);
      expect(r.ranFromArg).toBe("path");
      expect(r.note).toMatch(/instead of `command`/);
    },
  );

  test("a normal command is untouched (no note invented)", async () => {
    const r = await _shell({ command: "echo p316-ok" });
    expect(r.success).toBe(true);
    expect(String(r.stdout || "")).toMatch(/p316-ok/);
    expect(r.note).toBeUndefined();
    expect(r.ranFromArg).toBeUndefined();
  });

  test("a bare path arg still fails as empty command (no accidental execution)", async () => {
    const r = await _shell({ path: "/tmp/definitely-not-a-command.js" });
    expect(r.success).toBe(false);
    // Exact message, and proof no promotion happened. The old
    // /command field is empty|ENOENT|No such file/ OR also matched the ENOENT a
    // PROMOTED path would produce — so the exact regression this test exists to
    // catch would have stayed green. One message, no alternative to hide in.
    expect(r.ranFromArg).toBeUndefined();
    expect(r.note).toBeUndefined();
    expect(String(r.error || "")).toContain("shell_exec: command field is empty");
  });
});
