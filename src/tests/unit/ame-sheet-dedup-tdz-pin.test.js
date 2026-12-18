/**
 * creative-python-sheet-family — spreadsheet dedup TDZ + fail-open diagnostics
 * AME heartbeat 2026-11-09 (W1109 sweep continuation)
 *
 * WHY THIS EXISTS
 * `_createSpreadsheet` called the G2 deliverable-dedup gate with
 * `outPath: outFile` while `outFile` was still a `const` declared ~17 lines
 * BELOW the call. Every invocation therefore threw
 * `ReferenceError: Cannot access 'outFile' before initialization`, and an
 * empty catch around it swallowed the exception. Net effect: spreadsheet
 * dedup was dead from 2026-11-05 (G2 landing) until this fix — duplicates were
 * created instead of reusing the existing deliverable, with zero signal.
 *
 * CONTRACT PINNED HERE
 *   G1 behavioural : matching title reuses the existing spreadsheet and never
 *                    reaches the python writer (this test is red on the pre-fix
 *                    ordering — ReferenceError silently allowed the write)
 *   G2 behavioural : {dedup:false} still bypasses the gate
 *   G3 behavioural : a throwing dedup gate is fail-open (creation proceeds) and
 *                    reports exactly once, second hit stays silent (bounded)
 *   G4 behavioural : a throwing dedup record is fail-open (tool still succeeds)
 *                    and reports once
 *   G5 source pins : target path is resolved BEFORE the gate is consulted, no
 *                    empty catch bodies remain, warn-once is capped + Set-backed
 *                    and reports codes/classes only (never e.message)
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.join(__dirname, "..", "..");
const MANIFEST_KEY = path.join(__dirname, "..", "..", "runtime", "deliverable-manifest.js");
const SRC_FILE = path.join(ROOT, "tool-handlers", "creative-python-sheet-family.js");

// isolate manifests before the module (and its lazy requires) load
const TMP_MANIFEST = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-sheet-dedup-"));
process.env.YOY_DELIVERABLE_MANIFEST_DIR = TMP_MANIFEST;

const { applyCreativePythonSheetFamily } = require("../../tool-handlers/creative-python-sheet-family.js");

function makeExecutor({ pythonResult, notifyOk = true } = {}) {
  const calls = { python: [], notifies: [] };
  function FakeToolExecutor() {}
  FakeToolExecutor.prototype._downloadsDir = () => path.join(TMP_MANIFEST, "downloads");
  FakeToolExecutor.prototype._runPythonFile = async (script, timeout, mod) => {
    calls.python.push({ script, timeout, mod });
    if (pythonResult) return pythonResult;
    const out = path.join(TMP_MANIFEST, "out-" + crypto.randomUUID() + ".xlsx");
    fs.writeFileSync(out, "stub");
    return { ok: true, output: "OK:" + out };
  };
  FakeToolExecutor.prototype._notifyFileSaved = async (p, name) => {
    calls.notifies.push([p, name]);
    return notifyOk;
  };
  applyCreativePythonSheetFamily(FakeToolExecutor, {});
  return { exec: new FakeToolExecutor(), calls };
}

const TITLE = "Tokyo 14 Spots Trip Budget";

describe("creative-python-sheet-family — dedup TDZ + fail-open diagnostics", () => {
  afterAll(() => {
    delete process.env.YOY_DELIVERABLE_MANIFEST_DIR;
    try {
      fs.rmSync(TMP_MANIFEST, { recursive: true, force: true });
    } catch (err) {
      // Bounded: one line, code only — a vanished temp dir must leave a trace
      // instead of silently leaking an rm failure out of the suite.
      console.warn("[test:ame-sheet-dedup] tmp manifest cleanup failed:", err && err.code);
    }
  });

  it("G1: matching title reuses the existing deliverable and never runs python", async () => {
    const existing = path.join(TMP_MANIFEST, "existing-tokyo.xlsx");
    fs.writeFileSync(existing, "old");
    const manifest = require("../../runtime/deliverable-manifest.js");
    expect(manifest.record({ title: TITLE, filePath: existing, source: "create_spreadsheet" })).toBe(true);

    const { exec, calls } = makeExecutor();
    const res = await exec._createSpreadsheet({ title: TITLE, sheets: [{ name: "S1", rows: [["a"]] }] });

    expect(res.success).toBe(true);
    expect(res.deduped).toBe(true);
    expect(res.reused).toBe(true);
    expect(res.path).toBe(existing);
    // the pre-fix TDZ threw here, was swallowed, and python ran anyway
    expect(calls.python).toHaveLength(0);
  });

  it("G1b: an explicit explicit output_path allows a distinct artifact (D35-F002)", async () => {
    const { exec, calls } = makeExecutor();
    const target = path.join(TMP_MANIFEST, "distinct-sheet.xlsx");
    const res = await exec._createSpreadsheet({
      title: TITLE,
      output_path: path.join(TMP_MANIFEST, "distinct-sheet"),
      sheets: [{ name: "S1", rows: [["a"]] }],
    });
    expect(res.success).toBe(true);
    expect(res.deduped).toBeUndefined();
    expect(calls.python).toHaveLength(1);
    expect(fs.existsSync(path.dirname(target))).toBe(true);
  });

  it("G2: {dedup:false} bypasses the gate and writes", async () => {
    const { exec, calls } = makeExecutor();
    const res = await exec._createSpreadsheet({
      title: TITLE,
      sheets: [{ name: "S1", rows: [["a"]] }],
      dedup: false,
    });
    expect(res.success).toBe(true);
    expect(res.deduped).toBeUndefined();
    expect(calls.python).toHaveLength(1);
    expect(calls.python[0].mod).toBe("openpyxl");
  });

  it("G3: throwing dedup gate is fail-open and reports exactly once (bounded)", async () => {
    const realManifest = require.cache[require.resolve(MANIFEST_KEY)];
    const original = realManifest.exports;
    realManifest.exports = {
      check() {
        throw new Error("manifest exploded");
      },
      record: original.record,
    };
    const warns = [];
    const originalWarn = console.warn;
    console.warn = (...a) => warns.push(a.join(" "));
    try {
      const { exec, calls } = makeExecutor();
      const r1 = await exec._createSpreadsheet({ title: "Fail-open One", sheets: [{ name: "S", rows: [[]] }] });
      const r2 = await exec._createSpreadsheet({ title: "Fail-open Two", sheets: [{ name: "S", rows: [[]] }] });
      expect(r1.success).toBe(true);
      expect(r2.success).toBe(true);
      expect(calls.python).toHaveLength(2); // fail-open: creation never blocked
      const hits = warns.filter((w) => w.includes("create_spreadsheet.dedup-check"));
      expect(hits).toHaveLength(1); // second identical failure stays quiet
      expect(hits[0]).toMatch(/\(Error\)/); // class/code only
      expect(hits[0]).not.toContain("manifest exploded"); // never e.message
    } finally {
      console.warn = originalWarn;
      realManifest.exports = original;
    }
  });

  it("G4: throwing dedup record is fail-open and reports once", async () => {
    const realManifest = require.cache[require.resolve(MANIFEST_KEY)];
    const original = realManifest.exports;
    realManifest.exports = {
      check: original.check,
      record() {
        throw new Error("record exploded");
      },
    };
    const warns = [];
    const originalWarn = console.warn;
    console.warn = (...a) => warns.push(a.join(" "));
    try {
      const { exec } = makeExecutor();
      const res = await exec._createSpreadsheet({ title: "Record Fail", sheets: [{ name: "S", rows: [[]] }] });
      expect(res.success).toBe(true);
      expect(res.outcome).toBe("saved");
      const hits = warns.filter((w) => w.includes("create_spreadsheet.dedup-record"));
      expect(hits).toHaveLength(1);
      expect(hits[0]).not.toContain("record exploded");
    } finally {
      console.warn = originalWarn;
      realManifest.exports = original;
    }
  });

  it("G5: source pins — path resolved before gate, no empty catches, bounded code-only warns", () => {
    const src = fs.readFileSync(SRC_FILE, "utf8");
    const body = src.slice(src.indexOf("function applyCreativePythonSheetFamily"));

    // 1. the actual bug: target path must be initialised before the gate reads it
    const outFileInit = body.indexOf("const outFile = output_path");
    const gateCall = body.indexOf("_dedupCheck({ title: _cleanTitle, outPath: output_path ? outFile : undefined })");
    expect(outFileInit).toBeGreaterThan(-1);
    expect(gateCall).toBeGreaterThan(-1);
    expect(outFileInit).toBeLessThan(gateCall);

    // 2. no silent catch bodies left anywhere in the file
    const code = src.replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
    expect(code).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*\}/);

    // 3. warn helper is bounded, Set-backed, and reports codes only
    const helper = src.slice(src.indexOf("const _SHEET_WARN_CAP"), src.indexOf("const _safeStem "));
    expect(helper).toContain("new Set()");
    expect(helper).toContain("_SHEET_WARN_CAP");
    expect(helper).toContain("err.code || err.name");
    expect(helper).not.toContain("err.message");
    // helper must be defined before the module-init loads that call it
    expect(src.indexOf("function _sheetWarnOnce")).toBeLessThan(src.indexOf("const _safeStem "));

    // 4. ONE owner for the fail-open loads (1 def + 2 sites); warn count follows
    expect((src.match(/_loadOrFallback\(/g) || []).length).toBe(3);
    expect((src.match(/_sheetWarnOnce\(/g) || []).length).toBeGreaterThanOrEqual(4);
    for (const site of [
      "sheet.filename-safe-load",
      "sheet.cell-guard-load",
      "create_spreadsheet.dedup-check",
      "create_spreadsheet.dedup-record",
    ]) {
      expect(src).toContain(site);
    }
  });
});
