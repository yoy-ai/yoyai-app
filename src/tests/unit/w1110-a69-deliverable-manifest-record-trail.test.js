/**
 * [W1110-A69] Pin test — deliverable-manifest record() inner catch trail
 *
 * Lane: fix/deliverable-manifest-record-silent-catch-w1110
 * Target: src/runtime/deliverable-manifest.js record() — the inner
 * readFileSync/JSON.parse catch was `catch (_) {}` (census EMPTY).
 *
 * Contract pinned here (ZERO behavior change vs pre-fix):
 *   A69-1  ENOENT (normal first record) stays SILENT — no console.warn noise.
 *   A69-2  Corrupt JSON (SyntaxError, code undefined) leaves a bounded
 *          [W1110-A69]-tagged console.warn trail AND record() still succeeds
 *          (fresh-start semantics: corrupt manifest → seed manifest).
 *   A69-3  record() never throws — even when the manifest dir is unwritable
 *          the outer catch returns false (pre-existing contract, unchanged).
 *   A69-4  Source text: no bare `catch (_) {}` remains in the inner read
 *          block; the sentinel comment [W1110-A69] is present.
 */
const fs = require("fs");
const path = require("path");
const os = require("os");

const MOD_PATH = path.join(__dirname, "..", "..", "runtime", "deliverable-manifest.js");
const MOD_SRC = fs.readFileSync(MOD_PATH, "utf8");

// Single owner (was 3 copies): record() reads the dir env per call (_manifestDir:49).
const { record } = require(MOD_PATH);

const TRAIL_TAG = "record-read-fresh";

describe("[W1110-A69] deliverable-manifest record() catch trail", () => {
  let dir;
  let warns;
  let origWarn;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "w1110-a69-"));
    process.env.YOY_DELIVERABLE_MANIFEST_DIR = dir;
    warns = [];
    origWarn = console.warn;
    console.warn = (...a) => warns.push(a.join(" "));
  });

  afterEach(() => {
    console.warn = origWarn;
    delete process.env.YOY_DELIVERABLE_MANIFEST_DIR;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (rmErr) {
      // best-effort cleanup; bounded trail on stderr (warn spy is pinned by A69-1/2).
      process.stderr.write("[W1110-A69] tmp cleanup failed: " + String(rmErr && rmErr.message).slice(0, 200) + "\n");
    }
  });

  // Single owner (was 2 copies): a real file the caller wants recorded.
  function seedOut() {
    const out = path.join(dir, "out.docx");
    fs.writeFileSync(out, "x");
    return out;
  }

  // Single owner (was 2 copies): the record-read-fresh warn trail.
  function trail() {
    return warns.filter((w) => w.includes(TRAIL_TAG));
  }

  test("A69-1 ENOENT first record: silent, succeeds", () => {
    const out = seedOut();
    const ok = record({ title: "Tokyo Trip Spots", filePath: out, source: "test" });
    expect(ok).toBe(true);
    expect(trail()).toHaveLength(0);
    expect(fs.existsSync(path.join(dir, "tokyo-trip-spots.json"))).toBe(true);
  });

  test("A69-2 corrupt manifest JSON: bounded warn trail + fresh-start success", () => {
    const slugFile = path.join(dir, "tokyo-trip-spots.json");
    fs.writeFileSync(slugFile, "{ NOT JSON AT ALL ]]", "utf8"); // corrupt
    const out = seedOut();
    const ok = record({ title: "Tokyo Trip Spots", filePath: out, source: "test" });
    expect(ok).toBe(true); // best-effort contract: never throws, returns true
    const t = trail();
    expect(t.length).toBeGreaterThanOrEqual(1);
    expect(t[0].length).toBeLessThan(400); // bounded (2×slice caps)
    expect(t[0]).toContain("tokyo-trip-spots.json");
    // fresh-start: manifest replaced with valid seed containing exactly our file
    const m = JSON.parse(fs.readFileSync(slugFile, "utf8"));
    expect(Array.isArray(m.files)).toBe(true);
    expect(m.files).toHaveLength(1);
    expect(m.files[0].path).toBe(out);
  });

  test("A69-3 record() never throws on unwritable dir → false", () => {
    // force mkdirSync failure: point dir override at a path under a FILE
    const blocker = path.join(dir, "blocker");
    fs.writeFileSync(blocker, "x");
    process.env.YOY_DELIVERABLE_MANIFEST_DIR = path.join(blocker, "nested");
    let threw = null;
    let ok = null;
    try {
      ok = record({ title: "Any Topic Here", filePath: "/tmp/whatever.docx" });
    } catch (e) {
      threw = e;
    }
    expect(threw).toBeNull(); // outer catch holds: never throws
    expect(ok).toBe(false); // and reports failure
  });

  test("A69-4 source pins: sentinel present, no bare inner silent catch", () => {
    expect(MOD_SRC).toContain("[W1110-A69]");
    // the old pattern in the inner read block must be gone
    expect(MOD_SRC).not.toContain("} catch (_) {}");
  });
});
