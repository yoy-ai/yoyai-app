/**
 * [P3-19 2026-10-27 fleet audit] `create_diagram → ENOENT … copyfile '/var/folders/…'`
 *
 * writeTempAndRun said ok and then handed back an outputPath that no longer
 * existed; the raw copyFileSync error named mmdc's TEMP file, not anything the
 * model had passed, so the tool looked simply broken. The other real mode is the
 * opposite: the DEST directory never existed (the model asked for
 * …/diagrams/x.png before anyone made …/diagrams).
 */
const fs = require("fs");
const path = require("path");
const { mkTmpDir } = require("../helpers/tmp-dir.js");
const { deliverDiagramFile } = require("../../runtime/diagram-delivery.js");

describe("P3-19 deliverDiagramFile", () => {
  let root;
  beforeEach(() => {
    root = mkTmpDir("yoy-p319-");
  });
  afterEach(() => {
    // force:true already silences ENOENT. The swallowed teardown that used to
    // wrap this line was unreachable, not best-effort: deliverDiagramFile
    // RETURNS errors instead of throwing, so the read-only dir in the last test
    // is always still empty, chmod is restored before the asserts, and an empty
    // 0o500 dir deletes fine (measured). A swallow that can never fire only
    // hides real residue, so a genuine failure is now allowed to surface.
    fs.rmSync(root, { recursive: true, force: true });
  });

  test("creates the missing destination directory instead of failing", async () => {
    const src = path.join(root, "mmd-temp.png");
    fs.writeFileSync(src, "PNG");
    const dest = path.join(root, "deep", "nested", "diagram.png");
    const r = deliverDiagramFile(src, dest);
    expect(r.ok).toBe(true);
    expect(fs.existsSync(dest)).toBe(true);
    expect(fs.readFileSync(dest, "utf8")).toBe("PNG");
  });

  test("a missing temp file says mmdc produced nothing (not a bogus path error)", async () => {
    const r = deliverDiagramFile(path.join(root, "gone.png"), path.join(root, "out.png"));
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/wrote no file/);
    expect(r.error).toMatch(/rendering failure, not a path failure/);
    expect(r.error).toMatch(/Do not just retry the same call unchanged/);
  });

  test("cleans up mmdc's temp file after a successful copy", async () => {
    const src = path.join(root, "temp2.png");
    fs.writeFileSync(src, "PNG");
    const dest = path.join(root, "out2.png");
    deliverDiagramFile(src, dest);
    expect(fs.existsSync(src)).toBe(false);
    expect(fs.existsSync(dest)).toBe(true);
  });

  test.skipIf(process.platform === "win32")(
    // TODO(windows-variant): environment-dependent fixture (fs timing, tray, perms, app inventory, npm output) — needs Windows variant
    "an unwritable destination is reported as such, not as a copyfile stack",
    async () => {
      const src = path.join(root, "temp3.png");
      fs.writeFileSync(src, "PNG");
      const dest = path.join(root, "ro", "out.png");
      fs.mkdirSync(path.join(root, "ro"), { recursive: true });
      fs.chmodSync(path.join(root, "ro"), 0o500); // read+execute only
      const r = deliverDiagramFile(src, dest);
      fs.chmodSync(path.join(root, "ro"), 0o700);
      expect(r.ok).toBe(false);
      // our own prefix + the destination the model asked for; the OS text may
      // still mention copyfile, but it is now framed as "could not write <dest>"
      expect(r.error).toMatch(/^create_diagram: (could not write|cannot create output directory)/);
      expect(r.error).toContain(path.join(root, "ro"));
    },
  );
});
