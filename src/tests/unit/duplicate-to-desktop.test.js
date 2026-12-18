// Phase 3 — duplicate_to_desktop unit tests
// Policy: workspace = master record; Desktop = extra convenience copy only.
const assert = require("assert");
const os = require("os");
const path = require("path");
const fs = require("fs");
const boundaryFs = require("../../runtime/util/boundary-fs"); // [debt 2026-11-16] the eval'd impl routes fs through the single owner

// Extract the real implementation from file-ops-write.js (same convention as
// other unit tests that exercise prototype methods without booting Electron).
// [AME C494] _duplicateToDesktop moved verbatim from file-ops-tools.js.
const SRC = fs.readFileSync(path.join(__dirname, "../../tool-handlers/file-ops-write.js"), "utf8");
const START = SRC.indexOf("ToolExecutor.prototype._duplicateToDesktop");
assert.ok(START > 0, "implementation found in source");
// Indentation-aware end detection: closing must match declaration indent
// (early-return object closers inside the body are deeper-indented and ignored)
const _lineStart = SRC.lastIndexOf("\n", START) + 1;
const _indent = SRC.slice(_lineStart, START);
const _endMarker = "\n" + _indent + "};";
const _end = SRC.indexOf(_endMarker, START);
assert.ok(_end > START, "function end marker found");
const FN_SRC = SRC.slice(START, _end + _endMarker.length);
eval(FN_SRC.replace("ToolExecutor.prototype._duplicateToDesktop", "globalThis.__dupImpl"));

const exec = {
  _duplicateToDesktop: globalThis.__dupImpl,
  _trackFileToIndex: () => {},
};

// HERMETIC ENV (2026-10-25): the tool's contract — refuse when the machine has
// no Desktop — is correct for a server, but a GitHub runner has none either, so
// the collision and success paths failed with "Desktop directory not found" on
// CI. These tests are about the copy/collision logic, so give them a Desktop.
// Removed afterwards only when this suite created it (rmdir refuses if non-empty).
const DESKTOP = path.join(os.homedir(), "Desktop");
let createdDesktop = false;
beforeAll(() => {
  if (!fs.existsSync(DESKTOP)) {
    fs.mkdirSync(DESKTOP, { recursive: true });
    createdDesktop = true;
  }
});
afterAll(() => {
  if (createdDesktop) {
    try {
      fs.rmdirSync(DESKTOP);
    } catch (_e) {
      /* non-empty or already gone — never nuke real files */
    }
  }
});

describe("duplicate_to_desktop — Save Policy Phase 3", () => {
  test("refuses nonexistent source file", async () => {
    const r = await exec._duplicateToDesktop("/tmp/__no_such_file_abc123.docx");
    assert.strictEqual(r.success, false);
    assert.match(r.error, /not found/i);
  });

  test("refuses directory as source", async () => {
    const r = await exec._duplicateToDesktop(os.tmpdir());
    assert.strictEqual(r.success, false);
  });

  test("refuses missing filePath param", async () => {
    const r = await exec._duplicateToDesktop(undefined);
    assert.strictEqual(r.success, false);
  });

  test("rejects path traversal in newName (flat Desktop copy only)", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dup-test-"));
    const srcF = path.join(tmp, "master.svg");
    fs.writeFileSync(srcF, "<svg/>");
    const r = await exec._duplicateToDesktop(srcF, "../../evil/name.svg");
    if (r.success) {
      // Copy must land flat on Desktop, never in an "evil" subdir
      assert.strictEqual(path.dirname(r.filePath), path.join(os.homedir(), "Desktop"));
      assert.ok(!r.filePath.includes("evil"), "no traversal path in dest");
      fs.rmSync(r.filePath, { force: true });
    } else {
      assert.ok(r.error);
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test("collision never overwrites — appends -2 suffix, pre-existing file untouched", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dup-test-"));
    const srcF = path.join(tmp, "yoy-collide-probe.txt");
    fs.writeFileSync(srcF, "NEW");
    const desktop = path.join(os.homedir(), "Desktop");
    const probe = path.join(desktop, "yoy-collide-probe.txt");
    const preExisting = fs.existsSync(probe);
    if (!preExisting) fs.writeFileSync(probe, "PRE-EXISTING");
    try {
      const r = await exec._duplicateToDesktop(srcF);
      assert.strictEqual(r.success, true);
      assert.match(r.filePath, /yoy-collide-probe-\d+\.txt$/);
      assert.strictEqual(fs.readFileSync(probe, "utf8"), "PRE-EXISTING");
      fs.rmSync(r.filePath, { force: true });
    } finally {
      if (!preExisting) fs.rmSync(probe, { force: true });
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("success path reports both master and copy paths", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dup-test-"));
    const srcF = path.join(tmp, "yoy-dup-ok.pdf");
    fs.writeFileSync(srcF, "%PDF-1.4 test");
    const r = await exec._duplicateToDesktop(srcF);
    assert.strictEqual(r.success, true);
    assert.strictEqual(r.masterPath, path.resolve(srcF));
    assert.ok(fs.existsSync(r.filePath));
    assert.ok(fs.existsSync(r.masterPath), "workspace master untouched");
    fs.rmSync(r.filePath, { force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
