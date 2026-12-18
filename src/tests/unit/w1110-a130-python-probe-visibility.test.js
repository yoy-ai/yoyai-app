/**
 * [AME W1110-A130] Pin — python interpreter probe visibility
 * src/runtime/python-preflight.js `_findPy()` / `_probeErrorCode()`
 *
 * WHY THIS SUITE EXISTS
 * ---------------------
 * `_findPy()` decides whether the M5 pre-spawn python-syntax gate (the gate that
 * stopped the EN924 partial-deploy: id/it deployed, hi/ar/th silently skipped)
 * is ALIVE for a command. The old body was:
 *
 *     } catch (_) { /* keep looking *\/ }
 *     ...
 *     _pyBin = ""; // no python on host — skip gate rather than block everything
 *
 * Two different facts collapsed into one:
 *   (a) this host has no python          → skipping the gate is correct, benign
 *   (b) this host HAS python but the probe failed (3s timeout on a loaded box —
 *       vitest runs parallel workers, several agents share this machine — or
 *       EACCES/EMFILE/permission)         → the gate is DARK, and nothing said so
 *
 * Worse, (a) and (b) both wrote `""` into `_pyBin`, which is sticky for the whole
 * process: ONE transient timeout silently disabled the M5 gate until the process
 * died, with zero log line, zero counter, and no way for an operator to tell
 * "no python here" from "python broke once and we gave up".
 *
 * THE CONTRACT PINNED HERE
 * ------------------------
 *   1. ENOENT on every candidate = ABSENT → sticky (no re-probe per command),
 *      counters `absent`, no warn. Stable host fact, no noise.
 *   2. Any non-ENOENT failure = DEGRADED → NOT sticky; bounded backoff, one
 *      warn per episode carrying the real code, counters `failed`/`degraded`.
 *   3. After the backoff the probe re-runs and self-heals; recovery clears the
 *      warn flag so a LATER episode reports again (episode semantics).
 *   4. One broken interpreter does not darken the gate if another answers.
 *   5. A hostile `err.code` getter (it has thrown in production before — A128)
 *      can never escape `_findPy()`; it degrades instead.
 *   6. Source guard: the silent `/* keep looking *\/` swallow is gone and the
 *      counters live AT the catch site (a helper-hidden counter would let the
 *      census drop a finding while the code still swallows — A128 lesson).
 *   7. Real-host regression: the gate still allows valid python and still
 *      blocks a genuine syntax error.
 *
 * NOTE: vitest globals (describe/it/expect/vi) come from the repo vitest config
 * — do NOT import vitest (CJS require of vitest throws).
 */
const fs = require("fs");
const path = require("path");
const { pyPreflight, _findPy, _pyProbeState, _resetPyProbe } = require("../../runtime/python-preflight");

const MODULE_PATH = path.join(__dirname, "../../runtime/python-preflight.js");

function probeError(code) {
  const e = new Error("probe failed: " + code);
  e.code = code;
  return e;
}

/** Stub probe: each call shifts one outcome; undefined = success. */
function stubProbe(outcomes) {
  const calls = [];
  const fn = (bin) => {
    calls.push(bin);
    const next = outcomes.shift();
    if (next) throw next;
    return Buffer.alloc(0);
  };
  fn.calls = calls;
  return fn;
}

let warnSpy;
let warnImpl;

beforeEach(() => {
  _resetPyProbe();
  warnImpl = () => {};
  warnSpy = vi.spyOn(console, "warn").mockImplementation((...a) => warnImpl(...a));
});

afterEach(() => {
  warnSpy.mockRestore();
  vi.useRealTimers();
  _resetPyProbe(); // never poison the sticky cache for other suites
});

describe("A130 — absent vs degraded are different facts", () => {
  it("A130-1 ENOENT on every candidate = absent: sticky, counted, silent", () => {
    const run = stubProbe([probeError("ENOENT"), probeError("ENOENT")]);
    expect(_findPy(run)).toBe("");
    expect(run.calls).toEqual(["python3", "python"]);
    expect(_pyProbeState.probes).toBe(2);
    expect(_pyProbeState.absent).toBe(2);
    expect(_pyProbeState.failed).toBe(0);
    expect(_pyProbeState.degraded).toBe(0);
    expect(_pyProbeState.warned).toBe(false);
    // stable host fact → sticky: no probe per command
    expect(_findPy(run)).toBe("");
    expect(_pyProbeState.probes).toBe(2);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("A130-2 a transient failure is NOT cached forever (the old bug)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const run = stubProbe([probeError("ETIMEDOUT"), probeError("ETIMEDOUT")]);
    expect(_findPy(run)).toBe("");
    expect(_pyProbeState.degraded).toBe(1);
    expect(_pyProbeState.failed).toBe(2);
    expect(_pyProbeState.absent).toBe(0);
    expect(_pyProbeState.lastCode).toBe("ETIMEDOUT");
    expect(_pyProbeState.warned).toBe(true);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const msg = String(warnSpy.mock.calls[0][0]);
    expect(msg).toContain("DEGRADED");
    expect(msg).toContain("ETIMEDOUT");
    expect(msg).toContain("NOT cached permanently");
    expect(msg).toContain("failed=2");
    // inside the backoff window: no re-probe, and NO log storm
    expect(_findPy(run)).toBe("");
    expect(_pyProbeState.probes).toBe(2);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it("A130-3 after the backoff expires it re-probes and self-heals", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    expect(_findPy(stubProbe([probeError("EMFILE"), probeError("EMFILE")]))).toBe("");
    expect(_pyProbeState.warned).toBe(true);
    vi.setSystemTime(1000 + 31000);
    const good = stubProbe([]);
    expect(_findPy(good)).toBe("python3");
    expect(good.calls).toEqual(["python3"]);
    // recovery clears the episode flag → a later degradation reports again
    expect(_pyProbeState.warned).toBe(false);
    // sticky success: no further probing even long after
    vi.setSystemTime(1000 + 90000);
    expect(_findPy(good)).toBe("python3");
    expect(good.calls).toEqual(["python3"]);
  });

  it("A130-4 one broken interpreter does not darken the gate", () => {
    const run = stubProbe([probeError("EACCES")]); // python3 fails, python answers
    expect(_findPy(run)).toBe("python");
    expect(run.calls).toEqual(["python3", "python"]);
    expect(_pyProbeState.failed).toBe(1);
    expect(_pyProbeState.degraded).toBe(0);
    expect(_pyProbeState.warned).toBe(false);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("A130-5 hostile err.code getter cannot escape _findPy", () => {
    const hostile = () => {
      const e = {};
      Object.defineProperty(e, "code", {
        get() {
          throw new Error("getter exploded");
        },
      });
      return e;
    };
    let out;
    expect(() => {
      out = _findPy(stubProbe([hostile(), hostile()]));
    }).not.toThrow();
    expect(out).toBe("");
    expect(_pyProbeState.lastCode).toBe("UNREADABLE");
    expect(_pyProbeState.degraded).toBe(1);
  });

  it("A130-6 source guard: silent swallow gone, counters AT the catch site", () => {
    const src = fs.readFileSync(MODULE_PATH, "utf8");
    expect(src).not.toContain("/* keep looking */");
    expect(src).not.toContain('_pyBin = ""; // no python on host');
    expect(src).toContain("probeFailures += 1"); // catch-site counter
    expect(src).toContain("_pyProbeState.failed += 1");
    expect(src).toContain("_pyProbeState.degraded += 1");
    expect(src).toContain("_pyProbeRetryAt = Date.now() + _PY_TRANSIENT_BACKOFF_MS");
  });

  it("A130-7 real host: the M5 gate still allows valid code and blocks real errors", () => {
    _resetPyProbe();
    vi.useRealTimers();
    const bin = _findPy(); // real probe, no injection
    expect(typeof bin).toBe("string");
    if (!bin) {
      // host genuinely has no python — gate legitimately skipped, contract holds
      expect(_pyProbeState.absent).toBeGreaterThan(0);
      return;
    }
    const ok = ["python3 << 'PYEOF'", "import json", "print(json.dumps({'ok': True}))", "PYEOF"].join("\n");
    expect(pyPreflight(ok)).toBeNull();
    const bad = ["python3 << 'PY'", "def f(:", "  pass", "PY"].join("\n");
    const r = pyPreflight(bad);
    expect(r).not.toBeNull();
    expect(r.success).toBe(false);
    expect(r.error).toContain("M5 gate");
  });
});
