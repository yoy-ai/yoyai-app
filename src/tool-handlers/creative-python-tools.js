// creative-python-tools.js — Python-backed document/chart family extracted from creative-tools.js (AME Cycle 11)
// Methods: _pythonBin, _resolvePython, _runPythonScript, _runPythonFile,
//          _trackProgress, _getActivePlan
// Sheet family (_readSpreadsheet/_updateSpreadsheet/_createSpreadsheet) extracted
// to creative-python-sheet-family.js (AME C514).
// QR/3D family (_readQRCode/_createQrcode/_create3DModel) extracted to
// creative-python-qr3d-family.js (AME C515) — campaign file complete.
// Verbatim move — same-directory extraction, all relative requires resolve identically.
// Applied from within applyCreativeMixin (facade-internal delegation, caller surface unchanged).

let _getPath;
try {
  const { getPath } = require("../runtime/paths");
  _getPath = getPath;
} catch (e) {
  // expected: optional module — call sites null-check and degrade to cwd-joined
  // plan paths (best-effort, non-fatal: track_progress/get_active_plan surface
  // their own read errors to the model).
  if (global.YOY_DEBUG) console.warn("[python-tools] runtime/paths unavailable:", e?.message ? e.message : String(e).slice(0, 80));
  _getPath = null;
}
// PYTHON-UTF8: every generated .py must declare its encoding. Without a coding
// cookie CPython reads the file in 8192-byte chunks, and if a multi-byte UTF-8
// character straddles that boundary it aborts with a bogus
// "SyntaxError: Non-UTF-8 code starting with ..." and the document never builds.
let withUtf8Cookie;
try {
  ({ withUtf8Cookie } = require("../runtime/python-encoding"));
} catch (e) {
  // expected: optional module — identity passthrough is the documented fallback;
  // CPython itself raises a clear SyntaxError if the script really needs the
  // coding cookie (non-fatal, error stays visible in tool output).
  if (global.YOY_DEBUG) console.warn("[python-tools] python-encoding unavailable:", e?.message ? e.message : String(e).slice(0, 80));
  withUtf8Cookie = (s) => s;
}

// ─── fs single owner ─────────────────────────────────────────────────────
// security/detect-non-literal-fs-filename choke point for this module: every
// non-literal fs path (venv probe, tmpdir script write, active-plan read and
// write) routes through ONE audited owner family instead of raw call sites.
//   _fsTarget(): rejects non-string / empty / NUL-containing paths (NUL
//     truncates paths inside native code). Everything else passes through.
//   venv paths come from os.homedir(); plan paths from _getPath("projects");
//   tmp paths from mkdtempSync. An invalid target either reads as absent
//     (existsSync never-throw contract, _fsExists) or throws into the
//     callers' existing try/catch — no reachable behaviour changes.

function _fsExists(p) {
  try {
    return boundary.exists(_fsTarget(p));
  } catch (_) {
    if (global.YOY_DEBUG) console.warn("[python-tools] _fsExists probe failed:", _?.message ? _.message : String(_).slice(0, 80));
    return false; // keep existsSync's never-throw contract
  }
}

function _fsReadFile(p, enc) {
  return boundary.read(_fsTarget(p), enc);
}

function _fsWriteFile(p, data, enc) {
  return boundary.write(_fsTarget(p), data, enc);
}

// _safeStem moved to creative-python-qr3d-family.js with its sole consumers (AME C515).
// D35-F001 SAFE_CELL_PY guard moved to creative-python-sheet-family.js with its consumers (AME C514).

const { applyCreativePythonChartFamily } = require("./creative-python-chart-family");
const { applyCreativePythonSheetFamily } = require("./creative-python-sheet-family");
const { applyCreativePythonQr3dFamily } = require("./creative-python-qr3d-family");
const boundary = require("../runtime/util/boundary-fs");
const { _fsTarget } = require("../runtime/util/fs-target");

// [P3-169] One place that turns a missing-module death into something the model
// can act on. Applied inside _runPythonFile so all five python-backed callers
// inherit it with zero per-call-site changes.
function _withMissingModuleHint(errText) {
  const text = String(errText || "");
  try {
    const { missingPythonModule, describeMissingPythonModule } = require("./python-module-missing");
    const mod = missingPythonModule(text);
    if (!mod) return text;
    return `${text.trim()}\n\n💡 ${describeMissingPythonModule(mod)}`;
  } catch (_) {
    // Never let the hint layer replace the real error.
    if (global.YOY_DEBUG) console.warn("[python] missing-module hint failed:", _ && _.message);
    return text;
  }
}

function applyCreativePythonTools(ToolExecutor, deps = {}) {
  // ============================================
  // PHASE 5a: MULTIMEDIA TOOLS (Python-based, no GPU)
  // create_chart (matplotlib), create_presentation (python-pptx),
  // create_pdf (fpdf2), create_spreadsheet (openpyxl),
  // create_qrcode (qrcode), create_3d_model (trimesh)
  // ============================================

  /**
   * Find the Python binary — checks venv first, then system python3.
   * Returns { bin: string, ok: true } or { ok: false, error: string }
   */
  ToolExecutor.prototype._pythonBin = function (requireModule) {
    // Cached robust Python resolver for python-backed tools (docx/pptx/openpyxl/
    // matplotlib/fpdf2/cairosvg). Priority: resolver venv -> homebrew -> fallback.
    // ROOT-CAUSE FIX (2026-09-25): probe the module the CALLER needs and cache
    // PER MODULE, so a tool never silently runs on an interpreter lacking the
    // required library (the old code probed only cairosvg and cached one binary
    // for every python-backed tool).
    // HARDENED (2026-09-25): use the resolver's spawnSync-based pythonHasModules
    // probe instead of an execSync shell string -- the old probe broke on Windows
    // (2>/dev/null) and on paths containing spaces.
    const want = requireModule || "PIL";
    if (!this.__pythonBinCache || typeof this.__pythonBinCache === "string") this.__pythonBinCache = {};
    if (this.__pythonBinCache[want]) return this.__pythonBinCache[want];

    const { findPython, pythonHasModules } = require("../runtime/python-resolver");

    // [win-sync w1138e/w1144] Deep import-chain probes. `import qrcode` passes even when Pillow's _imaging C
    // extension is broken (bundled-python case, 2026-12-01): qrcode only touches PIL.Image at make_image() time,
    // so a shallow probe "verifies" an interpreter that cannot render one QR code. The diagram/SVG families have
    // the same shape — they request "PIL" but open with `from PIL import Image`. Probing the real chain lets the
    // resolver fall through to an interpreter that works.
    const _DEEP_PY_PROBE = {
      qrcode: ["qrcode", "qrcode.image.pil"],
      PIL: ["PIL", "PIL.Image"],
    };
    const _probes = _DEEP_PY_PROBE[want] || [want];

    // 1. Let the resolver pick the first candidate that can import the probe set.
    try {
      const info = findPython({ requiredModules: _probes });
      if (info && info.bin && info.verified) {
        this.__pythonBinCache[want] = info.bin;
        return info.bin;
      }
    } catch (_) {
      /* fall through — best-effort: explicit homebrew/local/PATH candidates
         below still get a chance; final failure surfaces via module probe. */
      if (global.YOY_DEBUG) console.warn("[python] resolver probe failed for", want, ":", _?.message ? _.message : String(_).slice(0, 80));
    }

    // 2. Extra explicit candidates (homebrew / local / PATH).
    for (const bin of ["/opt/homebrew/bin/python3", "/usr/local/bin/python3", "python3"]) {
      if (pythonHasModules(bin, _probes)) {
        this.__pythonBinCache[want] = bin;
        return bin;
      }
    }

    // 3. Nothing satisfied the module -- prefer the resolved venv (it owns the
    // site-packages) over a bare name that may have neither module.
    let _best = "python3";
    try {
      const _r = this._resolvePython();
      if (_r && _r.bin) _best = _r.bin;
    } catch (_) {
      // best-effort: venv preferred when reachable, otherwise bare python3 —
      // execFile failures below return { ok: false, error } to the caller.
      if (global.YOY_DEBUG) console.warn("[python] venv resolve failed:", _?.message ? _.message : String(_).slice(0, 80));
    }
    this.__pythonBinCache[want] = _best; // never a bare name
    return _best;
  };

  ToolExecutor.prototype._resolvePython = () => {
    const p = require("path");
    const os = require("os");
    // Cross-platform Python resolver
    try {
      const { findPython } = require("../runtime/python-resolver");
      const info = findPython();
      return { bin: info.bin, ok: true };
    } catch (_) {
      // Fallback to basic resolution
      if (global.YOY_DEBUG) console.warn("[python] python-resolver unavailable:", _?.message ? _.message : String(_).slice(0, 80));
      const venvPy = p.join(
        os.homedir(),
        "YOY",
        "source",
        ".venv",
        ...(process.platform === "win32" ? ["Scripts", "python.exe"] : ["bin", "python3"]),
      );
      if (_fsExists(venvPy)) return { bin: venvPy, ok: true };
      return {
        bin: process.platform === "win32" ? "python" : "python3",
        ok: true,
      };
    }
  };

  /**
   * Run a Python script and return { ok, output, error, exitCode }
   */
  ToolExecutor.prototype._runPythonScript = async function (script, timeoutMs = 30000) {
    const { execFile } = require("child_process");
    const { bin } = this._resolvePython();
    return new Promise((resolve) => {
      const proc = execFile(
        bin,
        ["-c", script],
        { windowsHide: true, timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 },
        (err, stdout, stderr) => {
          if (err) {
            resolve({
              ok: false,
              output: stdout || "",
              error: stderr || err.message,
              exitCode: err.code || 1,
            });
          } else {
            resolve({ ok: true, output: stdout, error: stderr, exitCode: 0 });
          }
        },
      );
    });
  };

  /**
   * Write a Python script to temp file, execute it, clean up.
   * Safer for complex scripts with quotes/special chars.
   *
   * [P3-169] `requireModule` (optional) makes the run happen on the interpreter
   * that can ACTUALLY import the library the script needs (_pythonBin already
   * probes-and-caches per module). Before this, every call here used the bare
   * _resolvePython() pick, so create_presentation ran on a venv that had no
   * pptx while a verified interpreter sat right next to it.
   * Omitting it keeps the old behaviour byte-for-byte.
   *
   * Failure text also gets the tool-lane recovery sentence when the script died
   * on `ModuleNotFoundError` — a raw traceback told the model nothing, and the
   * shell lane's /tmp/venv advice cannot repair a tool call.
   */
  ToolExecutor.prototype._runPythonFile = async function (scriptContent, timeoutMs = 30000, requireModule) {
    const fss = require("fs");
    const p = require("path");
    const os = require("os");
    const _want = typeof requireModule === "string" && requireModule ? requireModule : null;
    let bin;
    try {
      bin = _want && typeof this._pythonBin === "function" ? this._pythonBin(_want) : this._resolvePython().bin;
    } catch (_) {
      // The resolver must never be the reason a tool cannot run — degrade to the
      // unverified pick, which is exactly what every pre-P3-169 call did.
      if (global.YOY_DEBUG) console.warn("[python] resolver failed, using unverified python:", _ && _.message);
      bin = this._resolvePython().bin;
    }
    // [C777] Private temp dir per call — the same cure as P3-151 in
    // runtime/python-preflight.js. ONE shared name in os.tmpdir()
    // (`yoy_mm_${Date.now()}.py`) is overwritten by any two calls that land in
    // the same millisecond, which is trivial when the model fans out
    // (create_qrcode + create_spreadsheet) and under vitest parallel workers.
    // The body file then holds someone else's script (silent wrong result) or is
    // already gone (bare "Command failed: python3 <path>" with EMPTY stderr, so
    // the P3-169 ModuleNotFoundError hint never gets a chance to fire).
    let tmpDir = null;
    let tmpFile = null;
    // Both call sites below already guard this with their own try/catch, so no
    // third swallowed catch is introduced here (W50 ratchet: catches may shrink,
    // never grow).
    const _cleanup = () => {
      if (!tmpDir) return;
      fss.rmSync(tmpDir, { recursive: true, force: true });
    };
    try {
      tmpDir = fss.mkdtempSync(p.join(os.tmpdir(), "yoy-mm-"));
      tmpFile = p.join(tmpDir, "body.py");
      _fsWriteFile(tmpFile, withUtf8Cookie(scriptContent), "utf8");
      const { execFile } = require("child_process");
      return new Promise((resolve) => {
        execFile(
          bin,
          [tmpFile],
          { windowsHide: true, timeout: timeoutMs, maxBuffer: 10 * 1024 * 1024 },
          (err, stdout, stderr) => {
            try {
              _cleanup();
            } catch (_) {
              if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
            }
            if (err) {
              const _errText = stderr || err.message;
              resolve({
                ok: false,
                output: stdout || "",
                error: _withMissingModuleHint(_errText),
                bin,
                exitCode: err.code || 1,
              });
            } else {
              resolve({ ok: true, output: stdout, error: stderr, bin, exitCode: 0 });
            }
          },
        );
      });
    } catch (e) {
      try {
        _cleanup();
      } catch (_) {
        if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
      }
      return { ok: false, output: "", error: e.message, exitCode: 1 };
    }
  };

  applyCreativePythonChartFamily(ToolExecutor, deps);
  applyCreativePythonSheetFamily(ToolExecutor, deps);
  applyCreativePythonQr3dFamily(ToolExecutor, deps);

  // ── track_progress (project planning) ─────────────────────────
  ToolExecutor.prototype._trackProgress = async function (args) {
    try {
      const { waveId, waveStatus, note, projectId } = args || {};
      const planPath = _getPath("projects", this.dataDir || "");
      const p = require("path");
      const planFile = p.join(planPath, "active-plan.json");

      if (!_fsExists(planFile)) {
        return {
          success: false,
          error: "No active project plan. Create one with plan_project first.",
        };
      }

      const plan = JSON.parse(_fsReadFile(planFile, "utf8"));

      if (waveId && plan.waves?.[waveId]) {
        if (waveStatus) plan.waves[waveId].status = waveStatus;
        if (note) {
          if (!plan.waves[waveId].notes) plan.waves[waveId].notes = [];
          plan.waves[waveId].notes.push({
            timestamp: new Date().toISOString(),
            note,
          });
        }
      } else if (note) {
        if (!plan.notes) plan.notes = [];
        plan.notes.push({ timestamp: new Date().toISOString(), note });
      }

      plan.updatedAt = new Date().toISOString();
      _fsWriteFile(planFile, JSON.stringify(plan, null, 2), "utf8");

      return {
        success: true,
        planId: plan.projectId || plan.id,
        status: plan.status || "active",
        waves: plan.waves ? plan.waves.length : 0,
        note: "Progress tracked successfully",
      };
    } catch (e) {
      return { success: false, error: "track_progress error: " + e.message };
    }
  };

  // ── get_active_plan ───────────────────────────────────────────
  ToolExecutor.prototype._getActivePlan = async function (args) {
    try {
      const p = require("path");
      const planFile = p.join(_getPath("projects", this.dataDir || ""), "active-plan.json");

      if (!_fsExists(planFile)) {
        return {
          success: true,
          plan: null,
          message: "No active project plan found.",
        };
      }

      const plan = JSON.parse(_fsReadFile(planFile, "utf8"));
      return { success: true, plan };
    } catch (e) {
      return { success: false, error: "get_active_plan error: " + e.message };
    }
  };
}

module.exports = { applyCreativePythonTools };
