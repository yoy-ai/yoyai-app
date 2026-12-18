/**
 * P3-169 — a python-backed TOOL call that dies on `ModuleNotFoundError` must say
 * what to install, into which interpreter, and that retrying is pointless.
 *
 * Evidence (1,200 mirrored failure rows, 6 agents, 2026-10-27..11-01): 2 rows,
 * both GraceRoy, both `create_qrcode`, both verbatim
 *   `QR code creation failed: Traceback (most recent call last): … import qrcode
 *    ModuleNotFoundError: No module named 'qrcode'`
 * at 2026-11-01T09:35:17Z and again 10:44:33Z — 69 minutes apart, same tool,
 * same module, zero recovery text in between. The turn ended with no QR and no
 * idea why.
 *
 * Contract under test:
 *  1. `_runPythonFile(script, ms, "qrcode")` runs on the interpreter that can
 *     import `qrcode` (_pythonBin), not the unverified _resolvePython pick;
 *  2. omitting the third argument keeps the OLD path byte-for-byte (no probe);
 *  3. a real missing import comes back with the 💡 tool-lane sentence: install
 *     the DISTRIBUTION into YOY's venv, /tmp/venv cannot fix a tool call, do not
 *     retry;
 *  4. any other python failure keeps its original text and gains no 💡.
 */

const assert = require("node:assert");
const path = require("path");
const { spawnSync } = require("node:child_process");

const {
  missingPythonModule,
  pythonDistributionFor,
  describeMissingPythonModule,
} = require("../../tool-handlers/python-module-missing");
const { applyCreativePythonTools } = require("../../tool-handlers/creative-python-tools");

/** Verbatim GraceRoy stderr (2026-11-01T09:35:17Z). */
const GRACE_STDERR = `Traceback (most recent call last):
  File "/var/folders/j1/nfpjwmv54px5fq52l6qgwd_h0000gn/T/yoy_mm_1793525717730.py", line 3, in <module>
    import qrcode
ModuleNotFoundError: No module named 'qrcode'`;

const HAVE_PY =
  spawnSync(process.platform === "win32" ? "python" : "python3", ["-c", "print(1)"], {
    timeout: 15000,
    encoding: "utf8",
  }).status === 0;

/** Minimal executor: only the two resolvers _runPythonFile touches. */
function makeExecutor({ bin = process.platform === "win32" ? "python" : "python3", probes = [] } = {}) {
  class T {}
  applyCreativePythonTools(T);
  T.prototype._resolvePython = () => ({ bin, ok: true });
  T.prototype._pythonBin = (m) => {
    probes.push(m);
    return bin;
  };
  return new T();
}

describe("P3-169 — python tool lane names the missing module + the venv to install it into", () => {
  test("A1: the import name is lifted out of the real GraceRoy traceback", () => {
    assert.strictEqual(missingPythonModule(GRACE_STDERR), "qrcode");
  });

  test("A2: non missing-module failures yield null (no hint stealing)", () => {
    assert.strictEqual(missingPythonModule("SyntaxError: invalid syntax"), null);
    assert.strictEqual(missingPythonModule(""), null);
    assert.strictEqual(missingPythonModule(undefined), null);
  });

  test("A3: a dotted import maps to its root and the real PyPI distribution", () => {
    assert.deepStrictEqual(pythonDistributionFor("PIL.Image"), { root: "PIL", dist: "pillow" });
    assert.deepStrictEqual(pythonDistributionFor("qrcode"), { root: "qrcode", dist: "qrcode" });
    assert.deepStrictEqual(pythonDistributionFor("docx"), { root: "docx", dist: "python-docx" });
  });

  test("A4: the sentence carries the three facts the model keeps missing", () => {
    const t = describeMissingPythonModule("qrcode", { venvPython: "/V/venv/bin/python3" });
    assert.match(t, /not installed for ANY python/, t);
    assert.match(t, /machine state, not a bad call/, t);
    assert.match(t, /\/V\/venv\/bin\/python3 -m pip install qrcode/, t);
    assert.match(t, /\/tmp\/venv` install or `-m pip install --user` will NOT fix a tool call/, t);
    assert.match(t, /re-run this exact call once/, t);
    assert.doesNotMatch(t, /pip install qrcode\]/, "no stray extras");
  });

  test("A5: an import/distribution mismatch is called out explicitly", () => {
    const same = describeMissingPythonModule("qrcode");
    assert.doesNotMatch(same, /is the IMPORT name/, "qrcode needs no rename warning");
    const pil = describeMissingPythonModule("PIL");
    assert.match(pil, /`PIL` is the IMPORT name; `pip install PIL` installs nothing/, pil);
  });

  test("A6: the venv path comes from the resolver, not a hand-written literal", () => {
    const { getVenvPython } = require("../../runtime/python-resolver");
    assert.strictEqual(typeof getVenvPython, "function");
    const venv = getVenvPython();
    assert.ok(venv && path.isAbsolute(venv), String(venv));
    assert.ok(describeMissingPythonModule("qrcode").includes(venv), "hint names THIS machine's venv");
  });

  test("B1: passing a module routes the run through the verified interpreter", async () => {
    const probes = [];
    const t = makeExecutor({ probes });
    await t._runPythonFile("print('hi')", 20000, "openpyxl");
    assert.deepStrictEqual(probes, ["openpyxl"], "probe must be the module the script imports");
  });

  test("B2: omitting the module keeps the pre-P3-169 unverified pick (no probe)", async () => {
    const probes = [];
    const t = makeExecutor({ probes });
    await t._runPythonFile("print('hi')", 20000);
    assert.deepStrictEqual(probes, [], "default call must not add a spawn per tool call");
  });

  test("C1: a real missing import returns the 💡 install sentence (live python)", { timeout: 40000 }, async (ctx) => {
    if (!HAVE_PY) {
      ctx.skip();
      return;
    }
    const t = makeExecutor();
    const res = await t._runPythonFile("import yoy_missing_mod_p3_169\n", 20000, "yoy_missing_mod_p3_169");
    assert.strictEqual(res.ok, false);
    assert.match(res.error, /ModuleNotFoundError/, "the real traceback survives");
    assert.match(res.error, /💡 /, "hint marker present");
    assert.match(res.error, /pip install yoy_missing_mod_p3_169/);
    assert.match(res.error, /NOT fix a tool call/);
    assert.strictEqual(typeof res.bin, "string", "which interpreter ran is reported");
  });

  test("C2: a different runtime error is left untouched — no 💡", async (ctx) => {
    if (!HAVE_PY) {
      ctx.skip();
      return;
    }
    const t = makeExecutor();
    const res = await t._runPythonFile("raise SystemExit('boom-169')\n", 20000);
    assert.strictEqual(res.ok, false);
    assert.doesNotMatch(res.error, /💡 /, res.error);
    assert.match(res.error, /boom-169/);
  });
});
