/**
 * p3-27-source-tool-path-aliases.test.js — [P3-27 2026-10-27]
 *
 * Fleet evidence — Brian, 2026-10-27T06:53:49.977Z (failure-log, verbatim):
 *
 *   tool : read_file_chunk
 *   args : {"path":"~/YOY/Brian/workspace/AUTONOMOUS-LEDGER.md","offset":0,"limit":6000}
 *   error: The "path" argument must be of type string. Received undefined
 *
 * The file existed; only the key name was wrong. read_file / save_file /
 * list_directory all take `path`, while read_file_chunk / write_source_file /
 * patch_source_file take `filePath` — so a model that has been calling
 * read_file({path}) all day emits `path` here. The args reached
 * fs.readFileSync(undefined), Node threw a bare TypeError, the agent got no
 * correction signal, and the turn was wasted.
 *
 * Contract under test:
 *   1. `path` / `file` / `filename` / `file_path` are accepted aliases for `filePath`.
 *   2. start_line / end_line / start / end are accepted for read_file_chunk.
 *   3. offset/limit are NOT reinterpreted as line numbers (that would return a
 *      silently wrong slice) — instead the error says so, in words the agent can act on.
 *   4. The raw Node "must be of type string" string can never reach the caller.
 */

const os = require("os");
const fs = require("fs");
const path = require("path");
const { ToolExecutor } = require("../../tool-executor");
const { normalizeSourceToolArgs } = require("../../runtime/path-args");

const SCRATCH = fs.mkdtempSync(path.join(os.tmpdir(), "p3-27-"));
const BODY = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
const FIXTURE = path.join(SCRATCH, "ledger.md");

function mkExecutor() {
  const ex = new ToolExecutor({ dataDir: path.join(SCRATCH, "data") });
  ex.devMode = true; // source-file tools are devMode-gated
  ex.projectRoot = SCRATCH;
  return ex;
}

beforeAll(() => {
  fs.writeFileSync(FIXTURE, BODY.join("\n") + "\n");
});

afterAll(() => {
  try {
    fs.rmSync(SCRATCH, { recursive: true, force: true });
  } catch (_) {
    /* best-effort cleanup */
  }
});

describe("P3-27 normalizer: aliases", () => {
  test("path → filePath, and it reports which key it came from", () => {
    const out = normalizeSourceToolArgs("read_file_chunk", { path: "/abs/a.md", startLine: 1, endLine: 5 });
    expect(out.error).toBeNull();
    expect(out.args.filePath).toBe("/abs/a.md");
    expect(out.args.__aliasedFilePathFrom).toBe("path");
  });

  test("file / filename / file_path all alias to filePath", () => {
    for (const key of ["file", "filename", "file_path"]) {
      const out = normalizeSourceToolArgs("write_source_file", { [key]: "/abs/b.js", content: "x" });
      expect(out.error).toBeNull();
      expect(out.args.filePath).toBe("/abs/b.js");
    }
  });

  test("snake_case line bounds are accepted for read_file_chunk", () => {
    const out = normalizeSourceToolArgs("read_file_chunk", { path: "/abs/a.md", start_line: 3, end_line: 9 });
    expect(out.error).toBeNull();
    expect(out.args.startLine).toBe(3);
    expect(out.args.endLine).toBe(9);
  });

  test("a correct call is passed through untouched (same reference)", () => {
    const args = { filePath: "/abs/a.md", startLine: 1, endLine: 2 };
    const out = normalizeSourceToolArgs("read_file_chunk", args);
    expect(out.error).toBeNull();
    expect(out.args).toBe(args);
  });

  test("tools outside the source-file trio are never rewritten", () => {
    const args = { path: "/abs/a.md" };
    expect(normalizeSourceToolArgs("read_file", args).args).toBe(args);
    expect(normalizeSourceToolArgs("git_status", args).args).toBe(args);
  });
});

describe("P3-27 missing path: actionable error, never a raw TypeError", () => {
  test("the exact fleet args (path present) now succeed", async () => {
    const ex = mkExecutor();
    const out = await ex._executeToolCore("read_file_chunk", { path: FIXTURE, offset: 0, limit: 6000 });
    expect(out.success).toBe(true);
    expect(out.content.split("\n")[0]).toBe("line 1");
    expect(JSON.stringify(out)).not.toContain("must be of type string");
  });

  test("no path at all → names accepted keys, what was received, and the offset/limit trap", async () => {
    const ex = mkExecutor();
    const out = await ex._executeToolCore("read_file_chunk", { offset: 0, limit: 6000 });
    expect(out.success).toBe(false);
    expect(out.error).toContain("filePath");
    expect(out.error).toContain("offset"); // echoes what arrived
    expect(out.error).toContain("startLine"); // teaches the real param
    expect(out.error).toMatch(/1-BASED LINE NUMBER/);
    expect(out.error).not.toContain("must be of type string");
    expect(out.error).not.toContain("Received undefined");
  });

  test("offset/limit are NOT silently treated as line numbers", async () => {
    const ex = mkExecutor();
    const out = await ex._executeToolCore("read_file_chunk", { filePath: FIXTURE, offset: 10, limit: 5 });
    // path is known → we must NOT invent startLine=10/endLine=5 from offset/limit
    expect(out.success).toBe(true);
    expect(out.startLine).toBe(1);
    expect(out.endLine).toBe(BODY.length + 1); // trailing "\n" makes the last split element empty
    expect(out.content).toContain("line 40");
  });

  test("mixin guard: _readFileChunk(undefined) returns an error object instead of throwing", async () => {
    const ex = mkExecutor();
    const out = await ex._readFileChunk(undefined, 1, 10);
    expect(out.success).toBe(false);
    expect(out.error).toContain("filePath is required");
    expect(out.error).not.toContain("must be of type string");
  });

  test("mixin guard: _writeSourceFile(undefined) / _patchSourceFile(undefined) fail cleanly", async () => {
    const ex = mkExecutor();
    const w = await ex._writeSourceFile(undefined, "x");
    expect(w.success).toBe(false);
    expect(w.error).toContain("filePath is required");
    const w2 = await ex._writeSourceFile(FIXTURE, undefined);
    expect(w2.success).toBe(false);
    expect(w2.error).toContain("content must be a string");
    const p = await ex._patchSourceFile(undefined, "a", "b");
    expect(p.success).toBe(false);
    expect(p.error).toContain("filePath is required");
    const p2 = await ex._patchSourceFile(FIXTURE, undefined, "b");
    expect(p2.success).toBe(false);
    expect(p2.error).toContain("oldText is required");
  });
});
