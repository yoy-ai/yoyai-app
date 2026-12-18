/**
 * YOY Python Resolver — Cross-platform Python discovery
 * ─────────────────────────────────────────────────────────────────────────────
 * Finds the correct Python binary across macOS, Windows, and Linux.
 *
 * Priority:
 *   1. Environment override (KOKORO_PYTHON)           ← dev/testing
 *   2. Bundled portable Python (resources/python/)    ← ships with YOY
 *   3. YOY venv (userData/system/venv/)               ← auto-created by installer
 *   4. System Python                                  ← last resort
 *
 * ROOT-CAUSE FIX (2026-09-25): discovery previously checked ONLY that a binary
 * exists on disk — never that it can import the libraries a caller needs. A
 * bundled Python present but missing python-docx would be selected over a venv
 * that HAD the library, so create_document failed with "python-docx not
 * installed" even though a perfectly good interpreter was available.
 *
 * findPython({ requiredModules: ["docx"] }) now verifies imports per candidate
 * and falls through to the next one on failure, so the resolver picks the first
 * interpreter that can actually DO the job.
 *
 * Usage:
 *   const { findPython } = require('./python-resolver');
 *   const pythonBin = findPython();                       // existence only
 *   const docxPy = findPython({ requiredModules: ["docx"] }); // verified
 *   spawn(pythonBin, ['voice/kokoro-worker.py']);
 */

const path = require("path");
const fs = require("fs");

// ── ROOT-CAUSE FIX (2026-10-11): homebrew dylib discovery ──────────────────
// macOS Command-Line-Tools / system Python does NOT search /opt/homebrew/lib,
// so native-backed wheels (cairosvg → cairo-2) fail with:
//   "no library called \"cairo-2\" was found"
// even though brew installed them. Injecting the homebrew lib path into
// process.env ONCE here fixes every python child-process spawn (the resolver's
// own spawnSync probes AND creative-tools' execSync calls all inherit this
// env) — single choke point, zero per-call-site changes.
// Guarded: darwin only, path-exists only, append (never replace) user values.
try {
  if (process.platform === "darwin" && fs.existsSync("/opt/homebrew/lib")) {
    const _brewLib = "/opt/homebrew/lib";
    const _cur = process.env.DYLD_FALLBACK_LIBRARY_PATH || "";
    if (!_cur.split(path.delimiter).includes(_brewLib)) {
      process.env.DYLD_FALLBACK_LIBRARY_PATH = _cur ? _cur + path.delimiter + _brewLib : _brewLib;
    }
  }
} catch (_) {
  /* env injection must never break the resolver */
}
const os = require("os");
const { spawnSync } = require("child_process");

/**
 * Get the YOY data directory (matches runtime/paths.js logic).
 */
function _getDataDir() {
  if (process.env.YOY_DATA_DIR) return process.env.YOY_DATA_DIR;
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", "YOY AI");
  if (process.platform === "win32") return path.join(process.env.APPDATA || os.homedir(), "YOY AI");
  return path.join(os.homedir(), ".config", "YOY AI");
}

/**
 * Get the bundled portable Python path for the current platform.
 * Lives in resources/python/ — shipped with the app.
 */
function _getBundledPython() {
  // In dev mode (__dirname = src/runtime), check src/../resources/python/
  // In production (__dirname inside asar), check resources/python/
  let resourcesDir;

  if (__dirname.includes("app.asar")) {
    // Production: resources/ is next to the asar
    resourcesDir = path.join(path.dirname(__dirname), "resources");
  } else {
    // Development: resources/ is in the source root
    resourcesDir = path.join(__dirname, "..", "..", "resources");
  }

  const platform = process.platform;
  const arch = process.arch;

  if (platform === "darwin" && arch === "arm64") {
    return path.join(resourcesDir, "python", "macos-arm64", "bin", "python3");
  } else if (platform === "darwin") {
    return path.join(resourcesDir, "python", "macos-x64", "bin", "python3");
  } else if (platform === "win32") {
    return path.join(resourcesDir, "python", "win-x64", "python.exe");
  } else if (platform === "linux") {
    return path.join(resourcesDir, "python", "linux-x64", "bin", "python3");
  }

  return null;
}

/**
 * Get the YOY venv Python path for the current platform.
 */
function _getVenvPython() {
  try {
    const { getPath } = require("./paths");
    return getPath("venvPython");
  } catch (_) {
    const dataDir = _getDataDir();
    if (process.platform === "win32") {
      // eslint-disable-next-line yoy/no-hardcoded-data-paths
      return path.join(dataDir, "system", "venv", "Scripts", "python.exe");
    }
    // eslint-disable-next-line yoy/no-hardcoded-data-paths
    return path.join(dataDir, "system", "venv", "bin", "python3");
  }
}

/**
 * Portable Python installed as a YOY component (Settings → Capabilities →
 * Components → "Python 3.12 runtime"). This is the interpreter a brand-new
 * Mac can bootstrap everything from — no admin, no Homebrew, no CLT popup.
 */
function _getComponentPython() {
  try {
    const { componentBinFor } = require("./components/component-manager");
    const dataDir = _getDataDir();
    if (!dataDir) return null;
    return componentBinFor(dataDir, "python-runtime", "python3");
  } catch (_) {
    return null; // component layer unavailable — resolver degrades to the next candidate
  }
}

/**
 * Get system Python candidates for the current platform.
 */
function _getSystemPythonCandidates() {
  if (process.platform === "win32") {
    return [
      "python", // Windows: python.exe (from AppData/PATH)
      path.join(process.env.LOCALAPPDATA || "", "Programs", "Python", "Python312", "python.exe"),
      path.join(process.env.LOCALAPPDATA || "", "Programs", "Python", "Python311", "python.exe"),
      path.join(process.env.LOCALAPPDATA || "", "Programs", "Python", "Python310", "python.exe"),
    ];
  }
  return [
    "/opt/homebrew/bin/python3", // macOS Homebrew (Apple Silicon)
    "/opt/homebrew/bin/python3.12",
    "/opt/homebrew/bin/python3.11",
    "/usr/local/bin/python3", // macOS Intel / Linux
    "/usr/bin/python3", // Linux system
    "python3", // PATH fallback
  ];
}

/**
 * Check if a Python binary exists and is executable.
 */
function _pythonExists(pyPath) {
  if (!pyPath) return false;
  try {
    return fs.existsSync(pyPath);
  } catch (_) {
    return false;
  }
}

/**
 * Check whether a Python binary can import every module in `modules`.
 *
 * ROOT-CAUSE FIX (2026-09-25): existence is NOT capability. A binary may exist
 * yet lack the libraries a caller needs. This probe lets the resolver skip such
 * binaries instead of handing them to a script that will crash on import.
 *
 * @param {string} pyPath - Python binary (path or bare command name)
 * @param {string[]} modules - importable module names, e.g. ["docx", "PIL"]
 * @returns {boolean} true when every module imports cleanly
 */
function pythonHasModules(pyPath, modules) {
  if (!pyPath) return false;
  if (!modules || modules.length === 0) return true;
  try {
    const code = "import " + modules.join(", ");
    const res = spawnSync(pyPath, ["-c", code], {
      timeout: 15000,
      stdio: "ignore",
      windowsHide: true,
    });
    return res.status === 0;
  } catch (_) {
    return false;
  }
}

/**
 * Find the best available Python binary.
 *
 * @param {object} [opts] - Options
 * @param {string} [opts.appPath] - Override Electron app.getPath (for testing)
 * @param {boolean} [opts.skipBundled] - Skip bundled Python check
 * @param {string[]} [opts.requiredModules] - When set, each candidate must be able
 *   to import ALL of these modules; candidates that fail are skipped and the next
 *   one is tried. This is how create_document avoids picking a Python that lacks
 *   python-docx while a fully-provisioned venv sits right next to it.
 * @returns {{ bin: string, source: string, verified: boolean }}
 *   Python binary path, where it was found, and whether module verification ran.
 */
function findPython(opts = {}) {
  const requiredModules = Array.isArray(opts.requiredModules) ? opts.requiredModules : [];
  const verify = requiredModules.length > 0;

  // Accept a candidate only if it exists AND (when asked) can import the modules.
  const accept = (bin, source) => {
    if (!verify || pythonHasModules(bin, requiredModules)) {
      return { bin, source, verified: verify };
    }
    return null;
  };

  // 1. Environment override (for dev/testing)
  if (process.env.KOKORO_PYTHON && _pythonExists(process.env.KOKORO_PYTHON)) {
    const ok = accept(process.env.KOKORO_PYTHON, "env");
    if (ok) return ok;
  }

  // 2. Bundled portable Python (shipped with YOY)
  if (!opts.skipBundled) {
    const bundled = _getBundledPython();
    if (bundled && _pythonExists(bundled)) {
      const ok = accept(bundled, "bundled");
      if (ok) return ok;
    }
  }

  // 3. YOY venv (auto-created by installer/tier1.js)
  const venv = _getVenvPython();
  if (_pythonExists(venv)) {
    const ok = accept(venv, "venv");
    if (ok) return ok;
  }

  // 3.5 Portable Python installed as a component (user pressed Install in
  // Settings → Capabilities → Components). On a brand-new Mac this is the
  // interpreter tier1 uses to create the venv — venv stays preferred once it
  // exists because it carries the full package set.
  const componentPy = _getComponentPython();
  if (componentPy && _pythonExists(componentPy)) {
    const ok = accept(componentPy, "component");
    if (ok) return ok;
  }

  // 4. System Python
  const candidates = _getSystemPythonCandidates();
  for (const candidate of candidates) {
    // Bare command names (python3/python) can't be existence-checked on disk —
    // try them only after concrete paths, and only when verification is needed.
    const exists = _pythonExists(candidate);
    const isBare = candidate === "python3" || candidate === "python";
    if (exists || (isBare && verify)) {
      const ok = accept(candidate, "system");
      if (ok) return ok;
    }
  }

  // 5. Last resort: just return the platform default and let it fail with a clear error
  const fallback = process.platform === "win32" ? "python" : "python3";
  return { bin: fallback, source: "fallback", verified: false };
}

/**
 * Get the short Python command name for display/logging.
 * Returns just the basename, not the full path.
 */
function getPythonName() {
  const { bin, source } = findPython();
  return path.basename(bin);
}

// [P3-169] getVenvPython is exported so the python-backed TOOL lane can name the
// interpreter it is supposed to install into. shell-hints' generic advice
// ("make /tmp/venv") cannot fix a tool call: the tool probes THIS venv only.
module.exports = { findPython, getPythonName, pythonHasModules, getVenvPython: _getVenvPython };
