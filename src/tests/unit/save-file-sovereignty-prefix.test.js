/**
 * save-file-sovereignty-prefix — saveFile Mode 2 sovereignty boundary (RED-first)
 *
 * Root cause: src/runtime/sdk/tool-defs-core.js saveFile Mode 2 used
 * `rawResolved.startsWith(S._dataDir)` as the inside-DATA_DIR test. String
 * prefix matching treats SIBLING directories as inside:
 *   dataDir=/x/YOY  path=/x/YOY-old/f.md  → "/x/YOY-old/f.md".startsWith("/x/YOY") === true
 * → the file is written OUTSIDE DATA_DIR. FileManager._isInsideDataDir already
 * documents this exact trap (YOY-old must not count as inside YOY) and uses
 * path.relative; save_file must match the same rule.
 *
 * Second defect (same block): when the boundary redirects, the return string
 * reports `File saved: <requested path>` — a path the file was NOT written to.
 * Callers trust it and later operate on a file that does not exist
 * (observed live 2026-11-24: git add pathspec failures after silent redirect).
 *
 * App-level evidence: every claimed path is verified by real fs read-back.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const { saveFile } = require("../../runtime/sdk/tool-defs-core.js");
const { setExecutor } = require("../../runtime/sdk/tool-state.js");
const { getPath } = require("../../runtime/paths.js");

describe("save_file Mode 2 sovereignty boundary", () => {
  let root;
  let dataDir;
  let sibling;

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-save-sov-"));
    dataDir = path.join(root, "YOY");
    sibling = path.join(root, "YOY-old");
    fs.mkdirSync(path.join(dataDir, "projects"), { recursive: true });
    fs.mkdirSync(sibling, { recursive: true });
    setExecutor(null, dataDir);
  });

  afterAll(() => {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch (_e) {
      /* best-effort temp cleanup */
    }
  });

  it("T1 sibling-prefix directory is OUTSIDE DATA_DIR — file must not land there", async () => {
    const target = path.join(sibling, "escape.md");
    const msg = await saveFile.execute({
      content: "escape probe",
      intent: "escape probe",
      filename: target,
    });

    // The sibling path must NOT receive the write.
    expect(fs.existsSync(target)).toBe(false);
    // Redirected write must land inside DATA_DIR via the canonical projects dir.
    const landedPath = path.join(getPath("projects", dataDir), "escape.md");
    expect(fs.existsSync(landedPath)).toBe(true);
    expect(fs.readFileSync(landedPath, "utf8")).toBe("escape probe");
  });

  it("T2 redirect is disclosed and the returned path is the real one", async () => {
    const requested = path.join(root, "outside-request", "verdict.md");
    const msg = await saveFile.execute({
      content: "disclosure probe",
      intent: "disclosure probe",
      filename: requested,
    });

    // The claimed save path must be where the bytes actually are (read-back).
    const m = msg.match(/File saved[^:]*: ([^\s]+)/);
    expect(m).not.toBeNull();
    const claimedPath = m[1];
    expect(fs.existsSync(claimedPath)).toBe(true);
    expect(fs.readFileSync(claimedPath, "utf8")).toBe("disclosure probe");
    // The requested path must NOT exist (it was redirected, not written).
    expect(fs.existsSync(requested)).toBe(false);
    // Disclosure: the message must say it redirected and name the request.
    expect(/redirect/i.test(msg)).toBe(true);
    expect(msg).toContain(requested);
  });

  it("T3 inside-DATA_DIR writes are never redirected (no over-narrow scope)", async () => {
    const inside = path.join(dataDir, "projects", "keep-exact.md");
    const msg = await saveFile.execute({
      content: "keep probe",
      intent: "keep probe",
      filename: inside,
    });

    expect(fs.existsSync(inside)).toBe(true);
    expect(fs.readFileSync(inside, "utf8")).toBe("keep probe");
    expect(/redirect/i.test(msg)).toBe(false);
    expect(msg).toContain(inside);
  });
});
