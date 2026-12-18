/**
 * p3-154-read-file-given-a-shell-command.test.js — [P3-154 2026-11-01]
 *
 * Fleet evidence — GraceRoy, three separate turns, byte-for-byte the same shape
 * (elapsedMs 0 / 0 / 1 — the call died at the dispatch boundary, no disk I/O):
 *
 *   2026-11-01T00:12:21.218Z  read_file  args {"command":"cat /tmp/pm_state1.txt"}
 *   2026-11-01T00:13:58.775Z  read_file  args {"command":"cat /tmp/pm_switcher_seg.txt"}
 *   2026-11-01T00:26:46.979Z  read_file  args {"command":"cat /tmp/pm_v3_result.txt"}
 *   → read_file needs a file path and none was supplied. … You sent: {…}.
 *     If you meant a line range of a big file, read_file takes startLine/endLine
 *     or lines; read_file_chunk is the separate tool (…)
 *
 * The intent is unambiguous (read that one file), every path is absolute and
 * existed, and nothing about line ranges was ever involved — so the last
 * sentence sends the model to a tool it does not want, and it re-sent the same
 * shape three times. The system prompt teaches "read_file > cat", which is how a
 * model merges the two into read_file({"command":"cat …"}); the reverse swap
 * (shell_exec {"path": …}) exists in the same logs, so this is model-side, not a
 * routing bug.
 *
 * Contract under test:
 *   1. A plain `cat <file>` in read_file recovers the path (same file, same read).
 *   2. `head`/`tail`/`less`/`more`/`bat`/`nl`/`wc` with flags work; flags are not
 *      mistaken for the path.
 *   3. `~` is expanded (this runs after the shared expandTildeArgs pass).
 *   4. `cd <abs> && cat <rel>` resolves against that absolute cd target.
 *   5. Anything that is NOT a plain read (pipe, redirect, glob, `$`, `;`, several
 *      operands, unbalanced quote, relative path with no absolute cd, a verb that
 *      is not a read) is left alone — no guess, no different file read.
 *   6. Those refusals name the actual mistake ("command", shell_exec) and never
 *      mention line ranges / read_file_chunk.
 *   7. Canonical {path} calls stay untouched (same reference).
 *   8. End-to-end: the fleet's exact args now return the file's content.
 */

const os = require("os");
const fs = require("fs");
const path = require("path");
const { ToolExecutor } = require("../../tool-executor");
const { normalizeSourceToolArgs, READ_FILE_TOOLS } = require("../../runtime/path-args");

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), "p3-154-"));
const BIG = path.join(SCRATCH, "pm_state1.txt");
fs.writeFileSync(BIG, "alpha\nbravo\ncharlie\n", "utf8");

function mkExecutor() {
  const ex = new ToolExecutor({ dataDir: path.join(SCRATCH, "data") });
  ex.loadConfig = () => ({ security: { fileAccess: true } });
  return ex;
}

afterAll(() => {
  try {
    fs.rmSync(SCRATCH, { recursive: true, force: true });
  } catch (_) {
    /* best-effort cleanup */
  }
});

describe("P3-154 read_file given a shell read command", () => {
  test("the fleet's exact args recover the path instead of failing the turn", () => {
    for (const p of ["/tmp/pm_state1.txt", "/tmp/pm_switcher_seg.txt", "/tmp/pm_v3_result.txt"]) {
      const out = normalizeSourceToolArgs("read_file", { command: `cat ${p}` });
      expect(out.error).toBeNull();
      expect(out.args.path).toBe(p);
      expect(out.args.__aliasedPathFrom).toBe("command");
    }
  });

  test("other plain read verbs work and flags are not taken for the path", () => {
    expect(normalizeSourceToolArgs("read_file", { cmd: "head -n 20 /a.md" }).args.path).toBe("/a.md");
    expect(normalizeSourceToolArgs("read_file", { command: "tail -n 50 /b.log" }).args.path).toBe("/b.log");
    expect(normalizeSourceToolArgs("read_file", { command: "less /c.txt" }).args.path).toBe("/c.txt");
    expect(normalizeSourceToolArgs("read_file", { command: "wc -l /d.txt" }).args.path).toBe("/d.txt");
    expect(normalizeSourceToolArgs("read_file", { script: "cat /e.txt" }).args.path).toBe("/e.txt");
  });

  test("quoted paths keep their spaces", () => {
    expect(normalizeSourceToolArgs("read_file", { command: 'cat "/a b/c.txt"' }).args.path).toBe("/a b/c.txt");
    expect(normalizeSourceToolArgs("read_file", { command: "cat '/a b/d.txt'" }).args.path).toBe("/a b/d.txt");
  });

  test("`~` is expanded (this pass runs after expandTildeArgs)", () => {
    const out = normalizeSourceToolArgs("read_file", { command: "cat ~/notes/a.md" });
    expect(out.error).toBeNull();
    expect(out.args.path).toBe(path.join(os.homedir(), "notes", "a.md"));
  });

  test("relative operand resolves against an absolute cd target", () => {
    const out = normalizeSourceToolArgs("read_file", { command: `cd ${SCRATCH} && cat pm_state1.txt` });
    expect(out.error).toBeNull();
    expect(out.args.path).toBe(path.join(SCRATCH, "pm_state1.txt"));
  });

  test("anything that is not a plain read is refused, never guessed", () => {
    const refusals = [
      "cat /a.txt | grep x",
      "cat /a.txt > /b.txt",
      "cat /a.txt >> /b.txt",
      "cat *.md",
      "cat /a.txt; rm -rf /tmp/x",
      "cat $(pwd)/a.txt",
      "cat /a.txt /b.txt",
      'cat "/unclosed',
      "cat a.txt",
      "cd relative/dir && cat a.txt",
      "grep foo /a.txt",
      "echo hi",
      "ls -la /tmp",
    ];
    for (const command of refusals) {
      const out = normalizeSourceToolArgs("read_file", { command });
      expect(out.error).toBeTruthy();
      expect(out.args.path).toBeUndefined();
    }
  });

  test("a refusal names the swap and does not blame line ranges", () => {
    const out = normalizeSourceToolArgs("read_file", { command: "cat /a.txt | grep x" });
    expect(out.error).toMatch(/read_file call, not a shell/);
    expect(out.error).toMatch(/"command"/);
    expect(out.error).toMatch(/shell_exec/);
    expect(out.error).not.toMatch(/line range/);
    expect(out.error).not.toMatch(/read_file_chunk/);
  });

  test("a missing path with no shell key keeps the pre-existing guidance", () => {
    const out = normalizeSourceToolArgs("read_file", { lines: 10 });
    expect(out.error).toMatch(/needs a file path/);
    expect(out.error).toMatch(/read_file_chunk/);
  });

  test("canonical {path} passes through untouched (same reference)", () => {
    const args = { path: "/abs/a.md" };
    expect(normalizeSourceToolArgs("read_file", args).args).toBe(args);
  });

  test("other tools are untouched", () => {
    const args = { command: "cat /tmp/x.txt" };
    expect(normalizeSourceToolArgs("shell_exec", args).args).toBe(args);
    expect(READ_FILE_TOOLS.has("read_file")).toBe(true);
  });
});

describe("P3-154 end-to-end through the executor", () => {
  test("read_file({command:'cat <file>'}) now returns the file's content", async () => {
    const ex = mkExecutor();
    const res = await ex._executeToolCore("read_file", { command: `cat ${BIG}` });
    expect(res.success).toBe(true);
    expect(res.content).toContain("bravo");
  });

  test("a refused shape still fails with the honest message", async () => {
    const ex = mkExecutor();
    const res = await ex._executeToolCore("read_file", { command: `cat ${BIG} | head -1` });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/read_file call, not a shell/);
  });
});
