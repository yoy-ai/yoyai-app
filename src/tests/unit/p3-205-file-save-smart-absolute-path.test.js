/**
 * P3-205 — `file_save_smart` silently wrote an absolute path INSIDE projects/
 *          and reported success.
 *
 * Root cause: `path.join(dir, name)` concatenates instead of re-rooting, so
 *
 *   path.join("/…/Eric/workspace/projects", "/Users/macmini1/YOY/internal-docs/x.md")
 *     === "/…/Eric/workspace/projects/Users/macmini1/YOY/internal-docs/x.md"
 *
 * Fleet evidence (Eric on mini2, 2026-11-01):
 *   file_save_smart { filename: "/Users/macmini1/YOY/internal-docs/learning/2026-11-01-beat781-export…" }
 *   → success:true, path "/Users/macmini1/YOY/Eric/workspace/projects/Users/macmini1/YOY/internal-docs/…"
 *   → next turn `read_file` of the intended path → ENOENT.
 *
 * The write went to a tree nobody would look in, and the tool call said success —
 * so the turn produced neither the file nor an error to react to.
 *
 * Contract pinned here: a path the caller made absolute (or `~`-rooted) is taken
 * LITERALLY. `subfolder` may only ever root a bare filename; it can never
 * re-root an absolute one. Relative-name behaviour is unchanged.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const { applyFilesMemoryFamily } = require("../../tool-handlers/executor-files-memory-family.js");

const safeIntent = (s) =>
  String(s || "note")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "note";

function makeExecutor(dataDir) {
  class TE {
    constructor() {
      this.dataDir = dataDir;
      this.notified = [];
      this._notifyFileSaved = async (p, intent) => {
        this.notified.push({ path: p, intent });
      };
    }
  }
  applyFilesMemoryFamily(TE, { _safeIntentName: safeIntent });
  return new TE();
}

describe("P3-205 file_save_smart absolute path", () => {
  let root;
  let projectsDir;
  let te;

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-p3205-"));
    projectsDir = path.join(root, "workspace", "projects");
    te = makeExecutor(root);
  });

  afterAll(() => {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch (_e) {
      /* best-effort temp cleanup */
    }
  });

  it("G1 absolute filename is written exactly there — not under projects/", async () => {
    const target = path.join(root, "internal-docs", "learning", "beat781.md");
    const r = await te._caseFilesMemoryFamily("file_save_smart", {
      content: "g1 body\n",
      intent: "beat781 export",
      filename: target,
    });

    expect(r.success).toBe(true);
    expect(r.path).toBe(target);
    expect(fs.readFileSync(target, "utf8")).toBe("g1 body\n");
    // the old bug's shape must not exist anywhere on disk
    expect(fs.existsSync(path.join(projectsDir, target.replace(/^\//, "")))).toBe(false);
    expect(r.path.startsWith(projectsDir + path.sep)).toBe(false);
  });

  it("G2 the real fleet row shape: absolute filename + no subfolder (Eric/mini2)", async () => {
    const target = path.join(root, "internal-docs", "learning", "2026-11-01-beat781-export.md");
    const r = await te._caseFilesMemoryFamily("file_save_smart", {
      content: "# beat781\n",
      intent: "beat781 export",
      filename: target,
      type: "markdown",
    });

    expect(r.success).toBe(true);
    expect(r.path).toBe(target);
    expect(r.path).not.toMatch(/\/workspace\/projects\/Users\//);
    expect(fs.existsSync(target)).toBe(true);
  });

  it("G3 subfolder can never re-root an absolute filename (it is reported, not applied)", async () => {
    const target = path.join(root, "abs-ignored-sub", "note.md");
    const r = await te._caseFilesMemoryFamily("file_save_smart", {
      content: "g3\n",
      intent: "g3",
      filename: target,
      subfolder: "notes",
    });

    expect(r.success).toBe(true);
    expect(r.path).toBe(target);
    expect(fs.existsSync(path.join(projectsDir, "notes", target.replace(/^\//, "")))).toBe(false);
    expect(typeof r.note).toBe("string");
    expect(r.note).toMatch(/IGNORED/);
    expect(r.note).toContain(target);
  });

  it("G4 an absolute subfolder is taken literally as the directory", async () => {
    const dir = path.join(root, "elsewhere", "reports");
    const r = await te._caseFilesMemoryFamily("file_save_smart", {
      content: "g4\n",
      intent: "g4",
      filename: "monthly.md",
      subfolder: dir,
    });

    expect(r.success).toBe(true);
    expect(r.path).toBe(path.join(dir, "monthly.md"));
    expect(fs.readFileSync(r.path, "utf8")).toBe("g4\n");
    expect(r.note).toBeUndefined();
  });

  it("G5 relative filename + relative subfolder still lands under projects/ (no regression)", async () => {
    const r = await te._caseFilesMemoryFamily("file_save_smart", {
      content: "g5\n",
      intent: "g5",
      filename: "report.md",
      subfolder: "osworld-beats",
    });

    expect(r.success).toBe(true);
    expect(r.path).toBe(path.join(projectsDir, "osworld-beats", "report.md"));
    expect(fs.existsSync(r.path)).toBe(true);
    expect(r.note).toBeUndefined();
  });

  it("G6 bare filename keeps the legacy default under projects/", async () => {
    const r = await te._caseFilesMemoryFamily("file_save_smart", {
      content: "g6\n",
      intent: "legacy default",
    });

    expect(r.success).toBe(true);
    expect(r.path.startsWith(projectsDir + path.sep)).toBe(true);
    expect(path.basename(r.path)).toMatch(/^legacy-default-\d{4}-\d{2}-\d{2}\.docx$/);
    expect(fs.readFileSync(r.path, "utf8")).toBe("g6\n");
  });

  it("G7 ~-rooted filename expands to home and is NOT nested under projects/", async () => {
    const base = path.join(os.homedir(), `yoy-p3205-probe-${process.pid}`);
    const r = await te._caseFilesMemoryFamily("file_save_smart", {
      content: "g7\n",
      intent: "g7",
      filename: "~/yoy-p3205-probe-" + process.pid + "/tilde.md",
    });
    try {
      expect(r.success).toBe(true);
      expect(r.path).toBe(path.join(base, "tilde.md"));
      expect(r.path.startsWith(projectsDir + path.sep)).toBe(false);
      expect(fs.readFileSync(r.path, "utf8")).toBe("g7\n");
    } finally {
      try {
        fs.rmSync(base, { recursive: true, force: true });
      } catch (_e) {
        /* best-effort temp cleanup */
      }
    }
  });

  it("G8 failures keep their honest shape (content still required)", async () => {
    const r = await te._caseFilesMemoryFamily("file_save_smart", { intent: "no body" });
    expect(r.success).toBe(false);
    expect(r.error).toBe("content is required");
  });
});
