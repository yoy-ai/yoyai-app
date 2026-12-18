/**
 * [P3-21 2026-10-27 fleet audit] list_directory silently listed the CWD.
 *
 * Every other file tool accepts dirPath/directory (edit_file: filePath||path,
 * grep: dirPath||path||directory, run_tests: dirPath||path||cwd) — this arm read
 * ONLY args.path. So `{ dirPath: "/Users/x/YOY/source" }` fell through to
 * process.cwd(), returned success:true and a listing of somewhere else entirely.
 * The agent then acts on a directory it never actually looked at — the worst
 * kind of failure, because nothing in the result says "wrong".
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { ToolExecutor } = require("../../tool-executor.js");

const mkEx = () => new ToolExecutor({ loadConfig: () => ({ security: { lockedMode: false, fileAccess: true } }) });

describe("P3-21 list_directory honours dirPath", () => {
  let root;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-p321-"));
    fs.mkdirSync(path.join(root, "sub"));
    fs.writeFileSync(path.join(root, "sub", "a.txt"), "a");
    fs.writeFileSync(path.join(root, "sub", "b.txt"), "b");
  });
  afterEach(() => {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch (_) {
      /* best effort */
    }
  });

  test("dirPath is used (not the cwd) and returns its real contents", async () => {
    const r = await mkEx()._executeToolCore("list_directory", { dirPath: path.join(root, "sub") });
    expect(r.success).toBe(true);
    expect(r.path).toBe(path.join(root, "sub"));
    expect(r.items.map((i) => i.name).sort()).toEqual(["a.txt", "b.txt"]);
    expect(r.note).toBeUndefined();
  });

  test("directory / dir / folder aliases work too", async () => {
    for (const key of ["directory", "dir", "folder"]) {
      const r = await mkEx()._executeToolCore("list_directory", { [key]: path.join(root, "sub") });
      expect(r.success, key).toBe(true);
      expect(r.items.length, key).toBe(2);
    }
  });

  test("no path at all still lists the cwd, but says so", async () => {
    const r = await mkEx()._executeToolCore("list_directory", {});
    expect(r.success).toBe(true);
    expect(r.note).toMatch(/no path given/);
    expect(r.path).toBe(process.cwd());
  });

  test("a mistyped dirPath fails with advice instead of listing the cwd", async () => {
    const r = await mkEx()._executeToolCore("list_directory", { dirPath: path.join(root, "subb") });
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/list_directory failed/);
    expect(r.error).toMatch(/did you mean|Nearest existing parent|contains:/);
  });
});
