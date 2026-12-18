/**
 * p3-38-read-file-path-aliases.test.js — [P3-38 2026-10-28]
 *
 * Fleet evidence — Fay, 2026-10-28T05:01:28Z, three calls inside 14ms,
 * byte-for-byte the same shape (elapsedMs 1 / 2 / 3 — the handler bailed before
 * touching the disk):
 *
 *   tool : read_file
 *   args : {"filePath":"…/ame3/MISSION.md","lines":30}
 *   error: No file path provided
 *
 * The path was correct and the file existed. `read_file` only ever read
 * `args.path`, while read_file_chunk / write_source_file / patch_source_file
 * (the tools the same agents use all day) take `filePath` — so the model emitted
 * the sibling spelling and ate a bare five-word error that names neither the
 * accepted key nor what it received. Three guesses, then the turn is dead.
 * edit_file (filePath||path||file), list_directory (P3-21) and save_file (P3-28)
 * already alias; read_file was the last hold-out.
 *
 * Second bug in the same arm: the tool schema advertises `lines` ("Max lines
 * (default: full file)") but the arm called _readFile(args.path, args.startLine,
 * args.endLine) — `lines` was silently dropped, so `lines:30` on a big file
 * returned the full 20K-char dump. Same class as P3-28: the model follows the
 * contract it was given and pays for it.
 *
 * Contract under test:
 *   1. filePath / file / filename / file_path / fileName alias to `path`.
 *   2. A canonical {path} call passes through untouched (same reference).
 *   3. `lines` is honored as a 1-based line count from the top.
 *   4. Explicit startLine/endLine always win over `lines`.
 *   5. Truly missing path → error names the accepted aliases + what was received.
 *   6. End-to-end: the fleet's exact args now return the file's content.
 */

const os = require("os");
const fs = require("fs");
const path = require("path");
const { ToolExecutor } = require("../../tool-executor");
const {
  normalizeSourceToolArgs,
  expandTildeArgs,
  READ_FILE_TOOLS,
  READ_PATH_ALIASES,
} = require("../../runtime/path-args");

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), "p3-38-"));
const DATA_DIR = path.join(SCRATCH, "data");
const BIG = path.join(SCRATCH, "MISSION.md");

const LINES = [];
for (let i = 1; i <= 200; i += 1) LINES.push(`line-${String(i).padStart(3, "0")} ` + "x".repeat(40));
fs.writeFileSync(BIG, LINES.join("\n"), "utf8");

function mkExecutor() {
  const ex = new ToolExecutor({ dataDir: DATA_DIR });
  // fileAccess=true mirrors the fleet (outside-DATA_DIR reads are gated otherwise).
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

describe("P3-38 normalizer: read_file sibling path keys", () => {
  test("the fleet's exact args (filePath + lines) become {path, endLine}", () => {
    const out = normalizeSourceToolArgs("read_file", { filePath: "/abs/MISSION.md", lines: 30 });
    expect(out.error).toBeNull();
    expect(out.args.path).toBe("/abs/MISSION.md");
    expect(out.args.endLine).toBe(30);
    expect(out.args.__aliasedPathFrom).toBe("filePath");
  });

  test("every advertised alias is accepted", () => {
    for (const key of READ_PATH_ALIASES) {
      const out = normalizeSourceToolArgs("read_file", { [key]: "/abs/a.md" });
      expect(out.error).toBeNull();
      expect(out.args.path).toBe("/abs/a.md");
      expect(out.args.__aliasedPathFrom).toBe(key);
    }
  });

  test("canonical {path} passes through untouched (same reference)", () => {
    const args = { path: "/abs/a.md" };
    const out = normalizeSourceToolArgs("read_file", args);
    expect(out.error).toBeNull();
    expect(out.args).toBe(args);
  });

  test("`lines` is honored as a 1-based count from the top", () => {
    const out = normalizeSourceToolArgs("read_file", { path: "/abs/a.md", lines: 12 });
    expect(out.args.endLine).toBe(12);
    expect(out.args.startLine).toBeUndefined();
  });

  test("explicit startLine/endLine always win over `lines`", () => {
    const out = normalizeSourceToolArgs("read_file", {
      path: "/abs/a.md",
      lines: 5,
      startLine: 20,
      endLine: 40,
    });
    expect(out.args.startLine).toBe(20);
    expect(out.args.endLine).toBe(40);
  });

  test("garbage `lines` is not turned into a line range", () => {
    for (const bad of [0, -3, "abc", null, NaN, Infinity]) {
      const out = normalizeSourceToolArgs("read_file", { path: "/abs/a.md", lines: bad });
      expect(out.args.endLine).toBeUndefined();
      expect(out.error).toBeNull();
    }
  });

  test("truly missing path → actionable message naming the aliases", () => {
    const out = normalizeSourceToolArgs("read_file", { lines: 10 });
    expect(out.error).toBeTruthy();
    expect(out.error).toMatch(/needs a file path/);
    expect(out.error).toMatch(/filePath/);
    expect(out.error).toMatch(/You sent: .*"lines":10/);
    expect(out.error).not.toMatch(/^No file path provided$/);
  });

  test("non-file tools are untouched", () => {
    const args = { command: "ls" };
    expect(normalizeSourceToolArgs("shell_exec", args).args).toBe(args);
    expect(READ_FILE_TOOLS.has("read_file")).toBe(true);
  });

  test("source-tool behaviour is unchanged by the read_file branch", () => {
    const a = normalizeSourceToolArgs("read_file_chunk", { path: "/c.md", offset: 0, limit: 6000 });
    expect(a.error).toBeNull();
    expect(a.args.filePath).toBe("/c.md");

    const b = normalizeSourceToolArgs("read_file_chunk", { filePath: "/c.md", start_line: 3, end_line: 8 });
    expect(b.args.startLine).toBe(3);
    expect(b.args.endLine).toBe(8);
  });
});

describe("P3-38 end-to-end through the executor", () => {
  test("the fleet's exact args now read the file (not 'No file path provided')", async () => {
    const ex = mkExecutor();
    const res = await ex._executeToolCore("read_file", { filePath: BIG, lines: 30 });
    expect(res.success).toBe(true);
    expect(res.content).toContain("line-001");
    expect(res.content).toContain("line-030");
    expect(res.content).not.toContain("line-031");
    expect(res.linesReturned).toBe(30);
  });

  test("a big file is not dumped whole when `lines` is given", async () => {
    const ex = mkExecutor();
    const res = await ex._executeToolCore("read_file", { file: BIG, lines: 10 });
    expect(res.success).toBe(true);
    expect(res.content.length).toBeLessThan(2000);
    expect(res.totalLines).toBeGreaterThan(150);
  });

  test("missing path returns the actionable error, never the bare five words", async () => {
    const ex = mkExecutor();
    const res = await ex._executeToolCore("read_file", { lines: 30 });
    expect(res.success).toBe(false);
    expect(res.error).toMatch(/read_file needs a file path/);
    expect(res.error).toMatch(/filePath/);
  });

  test("protocol: aliased args still get `~` expanded (normalize then expand)", async () => {
    const out = normalizeSourceToolArgs("read_file", { filePath: "~/notes/a.md" });
    const expanded = expandTildeArgs(out.args);
    expect(expanded.path).toBe(path.join(os.homedir(), "notes", "a.md"));
    expect(expanded.path.startsWith("~")).toBe(false);
  });
});
