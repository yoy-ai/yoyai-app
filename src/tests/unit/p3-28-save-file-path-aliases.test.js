/**
 * p3-28-save-file-path-aliases.test.js — [P3-28 2026-10-27]
 *
 * Fleet evidence — 7-day window, 4 of 6 agents, 16 hits (Brian 2, GraceRoy 5,
 * Fay 4, Eric 5). The args are byte-identical every time, and they are exactly
 * the shape the SDK tool definition advertises (required: content + intent;
 * optional filename / type / subfolder):
 *
 *   tool : save_file
 *   args : {"content":"date\nupty…","filename":"ssh_journal_v6i.sh",
 *           "intent":"journalctl 查 v6i unit 死因…","subfolder":"osworld-beats"}
 *   error: save_file needs BOTH { path, content }. You sent: path✗ content✓.
 *          Re-send the full JSON with both fields — …
 *
 * The model obeyed the schema it was given and still lost the turn, because the
 * desktop handler (`_writeFile`) only ever read `args.path` — a key the SDK
 * schema never offered. Models also emit the sibling spellings (filePath /
 * file / fileName) because read_file and edit_file take those.
 *
 * Contract under test:
 *   1. `filename` / `filePath` / `fileName` / `file` / `name` alias to `path`.
 *   2. A bare filename + `subfolder` keeps the SDK's "inside projects/<subfolder>"
 *      meaning instead of collapsing to the projects root.
 *   3. A canonical {path, content} call passes through untouched (same reference).
 *   4. The fleet's exact args now write a real file.
 *   5. Truly missing path → error names the accepted aliases (never "path✗" alone).
 */

const os = require("os");
const fs = require("fs");
const path = require("path");
const { ToolExecutor } = require("../../tool-executor");
const { normalizeFileWriteArgs, expandTildeArgs } = require("../../runtime/path-args");

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), "p3-28-"));
const DATA_DIR = path.join(SCRATCH, "data");
const PROJECTS = path.join(DATA_DIR, "workspace", "projects");

function mkExecutor() {
  const ex = new ToolExecutor({ dataDir: DATA_DIR });
  // In the app this is wired to the config store; the security gate reads it.
  // fileAccess=true mirrors the fleet (write tools are gated otherwise).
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

describe("P3-28 normalizer: aliases", () => {
  test("filename → path, and it reports which key it came from", () => {
    const out = normalizeFileWriteArgs("save_file", { filename: "notes.md", content: "x" });
    expect(out.error).toBeNull();
    expect(out.args.path).toBe("notes.md");
    expect(out.args.__aliasedPathFrom).toBe("filename");
  });

  test("filePath / fileName / file / name all alias to path", () => {
    for (const key of ["filePath", "fileName", "file", "name"]) {
      const out = normalizeFileWriteArgs("save_file", { [key]: "/abs/x.md", content: "x" });
      expect(out.error).toBeNull();
      expect(out.args.path).toBe("/abs/x.md");
      expect(out.args.__aliasedPathFrom).toBe(key);
    }
  });

  test("write_file gets the same treatment as save_file", () => {
    const out = normalizeFileWriteArgs("write_file", { filename: "/abs/y.txt", content: "x" });
    expect(out.error).toBeNull();
    expect(out.args.path).toBe("/abs/y.txt");
  });

  test("bare filename + subfolder keeps the SDK's subfolder meaning", () => {
    const out = normalizeFileWriteArgs("save_file", {
      filename: "ssh_journal_v6i.sh",
      content: "date",
      subfolder: "osworld-beats",
    });
    expect(out.error).toBeNull();
    expect(out.args.path).toBe(path.join("osworld-beats", "ssh_journal_v6i.sh"));
  });

  test("subfolder never overrides a rooted or already-nested path", () => {
    const abs = normalizeFileWriteArgs("save_file", { filename: "/abs/a.md", content: "x", subfolder: "s" });
    expect(abs.args.path).toBe("/abs/a.md");
    const rel = normalizeFileWriteArgs("save_file", { filename: "sub/a.md", content: "x", subfolder: "s" });
    expect(rel.args.path).toBe("sub/a.md");
    const tilde = normalizeFileWriteArgs("save_file", { filename: "~/a.md", content: "x", subfolder: "s" });
    expect(tilde.args.path).toBe("~/a.md");
  });

  test("a canonical {path, content} call is passed through untouched (same reference)", () => {
    const args = { path: "/abs/a.md", content: "x", intent: "whatever" };
    const out = normalizeFileWriteArgs("save_file", args);
    expect(out.error).toBeNull();
    expect(out.args).toBe(args);
  });

  test("tools outside the write pair are never rewritten", () => {
    const args = { filename: "a.md", content: "x" };
    expect(normalizeFileWriteArgs("read_file", args).args).toBe(args);
    expect(normalizeFileWriteArgs("edit_file", args).args).toBe(args);
    expect(normalizeFileWriteArgs("shell_exec", args).args).toBe(args);
  });

  test("truly missing path → names the accepted aliases, never a bare 'path✗'", () => {
    const out = normalizeFileWriteArgs("save_file", { content: "x", intent: "y" });
    expect(out.error).toContain("aliases for path");
    expect(out.error).toContain("filename");
    expect(out.error).toContain("You sent:");
  });
});

describe("P3-28 end-to-end through the dispatch boundary", () => {
  test("the fleet's exact args now write a real file", async () => {
    const ex = mkExecutor();
    const fleetArgs = {
      content: "date\nuptime\n",
      filename: "ssh_journal_v6i.sh",
      intent: "journalctl 查 v6i unit 死因",
      subfolder: "osworld-beats",
    };
    const out = await ex._executeToolCore("save_file", fleetArgs);
    expect(out.success).toBe(true);
    const written = path.join(PROJECTS, "osworld-beats", "ssh_journal_v6i.sh");
    expect(fs.existsSync(written)).toBe(true);
    expect(fs.readFileSync(written, "utf8")).toBe("date\nuptime\n");
    expect(out.path).toBe(written); // the agent is told the real location
    expect(JSON.stringify(out)).not.toContain("needs BOTH");
  });

  test("filePath alias with a leading ~ is expanded by the very next dispatch step", () => {
    // Pure-function chain, no filesystem write: the aliased value must still be
    // `~`-expanded by expandTildeArgs (which only walks PATH_KEYS, so it would
    // never have seen `filename`/`filePath` before the alias existed).
    const composed = expandTildeArgs(normalizeFileWriteArgs("save_file", { filePath: "~/alias-home.txt", content: "hi" }).args);
    expect(composed.path).toBe(path.join(os.homedir(), "alias-home.txt"));
    expect(composed.path).not.toContain(`${path.sep}~${path.sep}`);
    expect(composed.__aliasedPathFrom).toBe("filePath");
  });

  test("missing path through the boundary returns the alias-aware error, not 'path✗'", async () => {
    const ex = mkExecutor();
    const out = await ex._executeToolCore("save_file", { content: "x", intent: "y" });
    expect(out.success).toBe(false);
    expect(out.error).toContain("aliases for path");
  });

  test("genuinely missing content still gets the empty-file guidance", async () => {
    const ex = mkExecutor();
    const out = await ex._executeToolCore("save_file", { path: "/abs/p3-28-c.md" });
    expect(out.success).toBe(false);
    expect(out.error).toContain("content✗");
    expect(out.error).toContain('use "" explicitly');
  });
});
