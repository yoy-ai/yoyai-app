/**
 * python-temp-file-collision.test.js — [2026-11-08] C777 (Hugo)
 *
 * WHY THIS EXISTS:
 *   `_runPythonFile` wrote every script to ONE shared name in os.tmpdir():
 *   `yoy_mm_${Date.now()}.py`. Two tool calls in the same millisecond — trivial
 *   when the model fans out (create_qrcode + create_spreadsheet) and certain
 *   under vitest's parallel workers — overwrite each other's body file. Outcome
 *   is either cross-execution (A runs B's python — silent wrong result) or a
 *   racing unlink (bare "Command failed: python3 <path>" with EMPTY stderr, so
 *   the ModuleNotFoundError recovery hint added by P3-169 never fires).
 *
 *   Observed 2026-11-08 22:26: p3-169 C1 failed with exactly that empty-stderr
 *   shape, and passed when run in isolation.
 *
 *   Same class + same cure as P3-151 in runtime/python-preflight.js: one private
 *   temp dir per call (mkdtempSync), removed with the call.
 *
 * CONTRACT:
 *   C1 concurrent calls inside ONE frozen millisecond never share a body file
 *   C2 the temp dir is private and gone after the call (no /tmp litter)
 *   C3 sequential calls still behave exactly as before (ok/error/exitCode)
 *
 * NOTE ON C1: the clock is FROZEN on purpose. A plain Promise.all does not
 * reproduce the defect — the eight calls land in different milliseconds, so the
 * pre-fix code got eight different filenames and the test went green against
 * broken code. Pinning Date.now() makes the collision deterministic and keeps
 * this test honest (verified red pre-fix, green post-fix).
 */

const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const { applyCreativePythonTools } = require("../../tool-handlers/creative-python-tools");

const PY = process.platform === "win32" ? "python" : "python3";
const HAVE_PY = spawnSync(PY, ["-c", "print(1)"], { timeout: 15000, encoding: "utf8" }).status === 0;

const FROZEN_MS = 1794138800000;

function makeExecutor() {
  class T {}
  applyCreativePythonTools(T);
  T.prototype._resolvePython = () => ({ bin: PY, ok: true });
  T.prototype._pythonBin = () => PY;
  return new T();
}

async function withFrozenClock(fn) {
  const realNow = Date.now;
  Date.now = () => FROZEN_MS;
  try {
    return await fn();
  } finally {
    Date.now = realNow;
  }
}

describe("_runPythonFile — per-call temp isolation (C777)", () => {
  test("C1: 8 concurrent calls in ONE frozen millisecond each run THEIR OWN body", async (ctx) => {
    if (!HAVE_PY) return ctx.skip();
    const t = makeExecutor();
    const scripts = Array.from({ length: 8 }, (_, i) => `print("BODY_${i}")`);
    const results = await withFrozenClock(() => Promise.all(scripts.map((s) => t._runPythonFile(s, 30000))));
    results.forEach((r, i) => {
      assert.strictEqual(r.ok, true, `call ${i} failed: ${r.error}`);
      assert.strictEqual(r.output.trim(), `BODY_${i}`, `call ${i} ran another call's body`);
    });
  }, 60000);

  test("C2: same-millisecond calls each own a unique private temp dir, and clean it", async (ctx) => {
    if (!HAVE_PY) return ctx.skip();
    const t = makeExecutor();
    // Collect only the dirs OUR calls create. Counting os.tmpdir() entries is
    // racy under vitest's parallel workers — other files create yoy-mm- dirs at
    // the same moment, so a before/after count produced a false red in the full
    // gate while passing standalone.
    const created = [];
    const realMkdtemp = fs.mkdtempSync;
    fs.mkdtempSync = (prefix, ...rest) => {
      const dir = realMkdtemp(prefix, ...rest);
      if (String(prefix).includes("yoy-mm-")) created.push(dir);
      return dir;
    };
    try {
      await withFrozenClock(() =>
        Promise.all([
          t._runPythonFile('print("X")', 30000),
          t._runPythonFile('print("Y")', 30000),
          t._runPythonFile('print("Z")', 30000),
        ]),
      );
    } finally {
      fs.mkdtempSync = realMkdtemp;
    }
    assert.strictEqual(created.length, 3, "each call must create its OWN private temp dir");
    assert.strictEqual(new Set(created).size, 3, "temp dirs must be unique per call");
    for (const dir of created) {
      assert.strictEqual(fs.existsSync(dir), false, `temp dir leaked after the call: ${dir}`);
    }
  }, 60000);

  test("C3: a failing script still reports the real stderr (hint path intact)", async (ctx) => {
    if (!HAVE_PY) return ctx.skip();
    const t = makeExecutor();
    const r = await t._runPythonFile("import yoy_c777_missing_mod\n", 30000, "yoy_c777_missing_mod");
    assert.strictEqual(r.ok, false);
    assert.match(String(r.error), /ModuleNotFoundError/, "real traceback must survive");
    assert.match(String(r.error), /💡 /, "P3-169 hint must still fire");
    assert.strictEqual(typeof r.bin, "string");
  }, 60000);

  test("C4: success path is unchanged (output, exitCode 0, bin reported)", async (ctx) => {
    if (!HAVE_PY) return ctx.skip();
    const t = makeExecutor();
    const r = await t._runPythonFile('print("hello c777")', 30000);
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.output.trim(), "hello c777");
    assert.strictEqual(r.exitCode, 0);
    assert.strictEqual(r.bin, PY);
  }, 60000);
});
