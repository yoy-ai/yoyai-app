/**
 * P3-190 — FileManager.save() ReferenceError class (regression pin)
 *
 * Root cause: commit 38643feb3 (AME b85 port, 2026-11-01) swapped
 * `fs.writeFileSync(tmpPath, content, "utf8")` for `writeFileAtomicSync(tmpPath, content)`
 * in src/runtime/file-manager/index.js but never imported the helper. Every
 * FileManager.save() call — file_save_smart, tool-defs-core save, memory-keeper
 * nightly consolidation — threw `ReferenceError: writeFileAtomicSync is not defined`.
 *
 * The repo-wide called-without-binding guard (src/runtime ZERO unbound callees)
 * was also red on main because of this single site.
 */
// describe/it/expect/beforeAll/afterAll are globals (vitest.config globals: true) — vitest cannot be require()d.
const fs = require("fs");
const os = require("os");
const path = require("path");

const FM_PATH = path.join(__dirname, "../../runtime/file-manager/index.js");

describe("P3-190 FileManager atomic write", () => {
  let tmpRoot;
  let fm;

  beforeAll(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-fm-p3190-"));
    const { FileManager } = require("../../runtime/file-manager/index.js");
    fm = new FileManager();
    fm.init(tmpRoot);
  });

  afterAll(() => {
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch (_e) {
      /* best-effort temp cleanup */
    }
  });

  it("imports writeFileAtomicSync (bare callee must exist at module scope)", () => {
    const src = fs.readFileSync(FM_PATH, "utf8");
    expect(src).toMatch(/require\(\s*["']\.\.\/util\/atomic-write["']\s*\)/);
    // and it must be the same helper the rest of src/runtime uses
    const mod = require("../../runtime/util/atomic-write.js");
    expect(typeof mod.writeFileAtomicSync).toBe("function");
  });

  it("save() does not throw ReferenceError and actually writes content", async () => {
    const content = "# P3-190 probe\n\natomic write survives the AME port.\n";
    const result = await fm.save(content, "p3190 atomic write probe", "notes");

    expect(result.success).toBe(true);
    expect(fs.existsSync(result.path)).toBe(true);
    expect(fs.readFileSync(result.path, "utf8")).toBe(content);
  });

  it("save() leaves no .tmp turd behind (tmp+rename, not in-place)", async () => {
    const result = await fm.save("second pass\n", "p3190 tmp residue probe", "notes");
    expect(fs.existsSync(`${result.path}.tmp`)).toBe(false);
  });
});
