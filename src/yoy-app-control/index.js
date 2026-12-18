/**
 * YOY App Control Integration Layer v1.0
 *
 * Discovers, manages, and executes YOY App Control harnesses
 * installed on the user's machine. Provides a clean interface
 * for tool-executor.js to invoke local CLI tools.
 *
 * Discovery order:
 *  1. User-saved path override (from config)
 *  2. System PATH (which binary)
 *  3. Common install locations (venv, homebrew, local/bin)
 *
 * Safety: READ/LIST ops fire immediately. WRITE/DELETE/DOWNLOAD
 * ops must pass SafetyGate before execution.
 */

const { exec } = require("child_process");
const { promisify } = require("util");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");

const execAsync = promisify(exec);

const logger = require("../runtime/logger");

// Single owner for the Ollama endpoint (was hardcoded at three call sites).
const OLLAMA_BASE = "http://127.0.0.1:11434";

// ΓöÇΓöÇΓöÇ Harness Registry ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ
const HARNESSES = [
  {
    id: "ollama",
    binary: "ollama",
    type: "system",
    name: "Ollama (Local AI)",
    description: "Run local LLMs like Llama 3, Gemma, Qwen ΓÇö 100% private, no API cost.",
    tools: [], // run_local_ai + list_local_models removed — LLM doesn't control local AI
    checkUrl: `${OLLAMA_BASE}/api/tags`, // HTTP health check
  },
  {
    id: "mermaid",
    binary: "mmdc",
    type: "npm",
    name: "Mermaid CLI",
    description: "Generate flowcharts, sequence diagrams, Gantt charts, ER diagrams from text.",
    tools: ["create_diagram"],
    extraPaths: ["/opt/homebrew/bin/mmdc", "/usr/local/bin/mmdc"],
  },
  {
    id: "python3",
    binary: "python3",
    type: "system",
    name: "Python (Pillow imaging)",
    description: "Edit, resize, crop, composite, and export images locally ΓÇö no GIMP needed.",
    tools: ["edit_image"],
  },
  {
    id: "libreoffice",
    binary: "yoy-app-control-libreoffice",
    type: "pip",
    name: "LibreOffice Documents",
    description: "Create ODT/DOCX/XLSX/PPTX documents and export to PDF locally.",
    tools: ["create_document"],
  },
  {
    id: "inkscape",
    binary: "yoy-app-control-inkscape",
    type: "pip",
    name: "Inkscape SVG",
    description: "Create scalable vector graphics, logos, icons, and illustrations.",
    tools: ["create_svg"],
  },
  {
    id: "drawio",
    binary: "yoy-app-control-drawio",
    type: "pip",
    name: "Draw.io Diagrams",
    description: "Create architecture diagrams, flowcharts, org charts ΓÇö export PNG/SVG.",
    tools: ["create_diagram_drawio"],
  },
  {
    id: "blender",
    binary: "yoy-app-control-blender",
    type: "pip",
    name: "Blender 3D",
    description: "Generate 3D scene JSON files for product visualisation and rendering.",
    tools: ["create_3d_scene"],
  },
  {
    id: "obs-studio",
    binary: "yoy-app-control-obs-studio",
    type: "pip",
    name: "OBS Studio",
    description: "Create OBS scene collections for streaming and screen recording.",
    tools: ["create_obs_scene"],
  },
  {
    id: "audacity",
    binary: "yoy-app-control-audacity",
    type: "pip",
    name: "Audacity Audio",
    description: "Generate Audacity project files for audio editing and mixing.",
    tools: ["create_audio_project"],
  },
  {
    id: "gimp",
    binary: "yoy-app-control-gimp",
    type: "pip",
    name: "GIMP Image Editor",
    description: "Advanced image editing via GIMP ΓÇö layers, masks, Script-Fu.",
    tools: ["edit_image_gimp"],
  },
];

// Common venv / install locations to probe
const COMMON_LOCATIONS = [
  // macOS standard locations
  "/opt/homebrew/bin", // Homebrew (Apple Silicon)
  "/usr/local/bin", // Homebrew (Intel) + most system tools
  "/usr/bin",
  // Ollama macOS app — binary lives here directly (symlink may not exist)
  "/Applications/Ollama.app/Contents/Resources",
  // User-local installs
  path.join(os.homedir(), ".local", "bin"),
  path.join(os.homedir(), "bin"),
  // Windows default install roots (DEEP-277): PATH probing alone misses per-user installs
  ...(process.platform === "win32"
    ? [
        path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "Programs"),
        path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "npm"),
        "C:\\Program Files",
      ]
    : []),
];

// ΓöÇΓöÇΓöÇ Discovery ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ
// WIN-PLATFORM (DEEP-277): cmd.exe has no `which` and no /dev/null target, so every
// harness read as "unavailable" on Windows. `where` is the cmd equivalent and cmd
// discards stderr with `2>nul`.
const IS_WINDOWS = process.platform === "win32";
const DISCARD_STDERR = IS_WINDOWS ? "2>nul" : "2>/dev/null";

async function whichBinary(binary) {
  try {
    const probe = IS_WINDOWS ? `where "${binary}"` : `which "${binary}"`;
    const { stdout } = await execAsync(`${probe} ${DISCARD_STDERR}`);
    // `where` prints one match per line - first match wins.
    const first = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean);
    return first || null;
  } catch {
    return null;
  }
}

async function probePaths(binary, extras = []) {
  const candidates = [...COMMON_LOCATIONS.map((d) => path.join(d, binary)), ...extras];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

async function isOllamaRunning() {
  return new Promise((resolve) => {
    http
      .get(`${OLLAMA_BASE}/api/tags`, { timeout: 2000 }, (res) => {
        resolve(res.statusCode === 200);
        res.resume();
      })
      .on("error", () => resolve(false));
  });
}

/**
 * Scan for available harnesses.
 * @param {Object} savedPaths - { id: '/path/to/binary' } from user config
 * @returns {Object} { id: { ...harness, path, available, running? } }
 */
async function scanHarnesses(savedPaths = {}) {
  const results = {};

  for (const h of HARNESSES) {
    let foundPath = savedPaths[h.id] || null;

    // Ollama: HTTP health check is primary. Binary probe is secondary (for UI display only).
    // Users install Ollama as /Applications/Ollama.app — binary lives inside the bundle.
    // HTTP API works regardless of PATH — health check only.
    if (h.id === "ollama") {
      const running = await isOllamaRunning();
      // Extra probes: macOS app bundle + common symlink locations
      const ollamaExtras = [
        "/Applications/Ollama.app/Contents/Resources/ollama",
        "/usr/local/bin/ollama",
        "/opt/homebrew/bin/ollama",
        path.join(
          process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
          "Programs",
          "Ollama",
          "ollama.exe",
        ),
      ];
      const binaryPath =
        foundPath || (await whichBinary(h.binary)) || ollamaExtras.find((p) => fs.existsSync(p)) || null;
      // available = HTTP running (primary) OR binary found (fallback for offline display)
      results[h.id] = { ...h, path: binaryPath, available: running || !!binaryPath, running };
      continue;
    }

    // Check python3 with Pillow
    if (h.id === "python3") {
      // Windows ships python.exe / py.exe, not python3 (DEEP-277)
      const py =
        foundPath ||
        (await whichBinary("python3")) ||
        (IS_WINDOWS ? await whichBinary("python") : null) ||
        (await probePaths("python3"));
      let pillowOk = false;
      if (py) {
        try {
          const { stdout } = await execAsync(`"${py}" -c "import PIL; print('ok')" ${DISCARD_STDERR}`);
          pillowOk = stdout.trim() === "ok";
        } catch (_pilErr) {
          // Was `catch {}` — a missing/broken PIL install showed up as "pillowOk: false"
          // with no way to tell absent Python from absent Pillow from broken Python.
          logger.debug(`[AppControl] Pillow probe failed (${py}): ${_pilErr?.message || _pilErr}`);
        }
      }
      results[h.id] = { ...h, path: py, available: !!py && pillowOk, pillowOk };
      continue;
    }

    // Standard binary check
    if (!foundPath) {
      foundPath = (await whichBinary(h.binary)) || (await probePaths(h.binary, h.extraPaths || []));
    }

    results[h.id] = { ...h, path: foundPath || null, available: !!foundPath };
  }

  return results;
}

// ΓöÇΓöÇΓöÇ Execution ΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇΓöÇ

/**
 * Execute a YOY App Control harness command.
 */
/**
 * PATH for spawned CLI harnesses.
 * BUG (24Oct2026): Electron is launched by the keep-alive script/Finder, so its
 * process.env.PATH often lacks Homebrew + nvm bins. Any shebang script
 * (`#!/usr/bin/env node`, e.g. mmdc = mermaid-cli) then dies with
 * "env: node: No such file or directory" and create_diagram fails outright.
 * Always append the standard node locations, de-duplicated, never clobbering
 * whatever the host already had.
 */
function harnessEnv() {
  const os = require("os");
  const path = require("path");
  const sep = process.platform === "win32" ? ";" : ":";
  const extra = [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    path.join(os.homedir(), ".nvm/versions/node/current/bin"),
  ];
  if (process.platform === "win32") {
    extra.push(path.join(process.env.APPDATA || "", "npm"));
  }
  const cur = (process.env.PATH || "").split(sep).filter(Boolean);
  const merged = [];
  for (const d of [...cur, ...extra]) if (d && !merged.includes(d)) merged.push(d);
  return { ...process.env, PATH: merged.join(sep) };
}

async function executeHarness(binaryPath, args, timeoutMs = 60000) {
  const cmd = `"${binaryPath}" ${args}`;
  try {
    const { stdout, stderr } = await execAsync(cmd, { timeout: timeoutMs, env: harnessEnv() });
    return { ok: true, output: stdout.trim(), stderr: stderr.trim() };
  } catch (e) {
    return { ok: false, output: "", error: e.message, stderr: e.stderr || "" };
  }
}

/**
 * Execute an inline Python script.
 */
let withUtf8Cookie;
try {
  ({ withUtf8Cookie } = require("../runtime/python-encoding"));
} catch (_pyEncErr) {
  // Was `catch (e) {}` (binding discarded) — if runtime/python-encoding.js ever
  // fails to load, every inline-Python script silently loses UTF-8 safety with
  // no diagnostic trail. Fallback behaviour unchanged.
  logger.debug(`[AppControl] python-encoding require failed, using no-op wrapper: ${_pyEncErr?.message || _pyEncErr}`);
  withUtf8Cookie = (s) => s;
} // PYTHON-UTF8: see src/runtime/python-encoding.js

async function executePython(script, timeoutMs = 30000, requiredModules = []) {
  const tmpFile = path.join(os.tmpdir(), `yoy_python_${Date.now()}.py`);
  try {
    fs.writeFileSync(tmpFile, withUtf8Cookie(script), "utf8");
    // [win-sync w1133d] The caller knows which module the script imports. Blindly preferring the instance venv
    // (then a bare python3) meant a venv-less agent root ran every document script on an interpreter without
    // docx/openpyxl/pptx — the tool then reported a capability error for a machine that had the library one
    // interpreter away. Ask the resolver for a python that can import what the script needs; the old order stays
    // as the fallback so nothing regresses when the hint is absent or unsatisfiable.
    let pyPath = null;
    if (Array.isArray(requiredModules) && requiredModules.length) {
      try {
        const info = require("../runtime/python-resolver").findPython({ requiredModules });
        if (info && info.bin && info.verified) pyPath = info.bin;
      } catch (_resolveErr) {
        logger.debug(`[AppControl] python resolver probe failed (falling back): ${_resolveErr?.message || _resolveErr}`);
      }
    }
    if (!pyPath) {
      // Prefer venv Python (has python-docx, openpyxl, python-pptx etc.)
      // Fall back to system python3 if venv not present
      const venvPython = require("../runtime/paths.js").getPath("venvPython");
      pyPath = fs.existsSync(venvPython) ? venvPython : (await whichBinary("python3")) || "python3";
    }
    const { stdout, stderr } = await execAsync(`"${pyPath}" "${tmpFile}"`, { timeout: timeoutMs });
    return { ok: true, output: stdout.trim(), stderr: stderr.trim() };
  } catch (e) {
    return { ok: false, output: "", error: e.message };
  } finally {
    try {
      fs.unlinkSync(tmpFile);
    } catch (_cleanupErr) {
      // Was `catch {}` — tmp python scripts could silently leak in os.tmpdir()
      // forever (copy/unlink failures invisible). Result unchanged; leak now visible in debug.
      logger.debug(`[AppControl] executePython cleanup failed for ${tmpFile}: ${_cleanupErr?.message || _cleanupErr}`);
    }
  }
}

/**
 * Call Ollama HTTP API.
 */
async function callOllama(endpoint, body = null, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const url = `${OLLAMA_BASE}${endpoint}`;
    const data = body ? JSON.stringify(body) : null;
    const options = {
      method: body ? "POST" : "GET",
      headers: data ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } : {},
      timeout: timeoutMs,
    };
    const req = http.request(url, options, (res) => {
      let raw = "";
      res.on("data", (chunk) => (raw += chunk));
      res.on("end", () => {
        try {
          resolve({ ok: true, data: JSON.parse(raw), status: res.statusCode });
        } catch {
          resolve({ ok: true, data: raw, status: res.statusCode });
        }
      });
    });
    req.on("error", (e) => resolve({ ok: false, error: e.message }));
    req.on("timeout", () => {
      req.destroy();
      resolve({ ok: false, error: "Ollama request timed out" });
    });
    if (data) req.write(data);
    req.end();
  });
}

/**
 * Write a temp file to disk, run a command on it, return result.
 * Used for Mermaid diagram generation.
 */
async function writeTempAndRun(content, ext, binaryPath, argsTemplate, timeoutMs = 30000) {
  const tmpIn = path.join(os.tmpdir(), `yoy_${Date.now()}_in.${ext}`);
  const tmpOut = argsTemplate.includes("{OUT}") ? path.join(os.tmpdir(), `yoy_${Date.now()}_out.png`) : null;
  try {
    fs.writeFileSync(tmpIn, content, "utf8");
    const args = argsTemplate.replace("{IN}", `"${tmpIn}"`).replace("{OUT}", tmpOut ? `"${tmpOut}"` : "");
    const result = await executeHarness(binaryPath, args, timeoutMs);
    if (result.ok && tmpOut && fs.existsSync(tmpOut)) {
      result.outputPath = tmpOut;
      result.outputBase64 = fs.readFileSync(tmpOut).toString("base64");
    }
    return result;
  } finally {
    // tmpOut lifecycle: caller owns cleanup (_createDiagram unlinks after copy) — pinned by mermaid-tempout-preserve.test.js
    try {
      fs.unlinkSync(tmpIn);
    } catch (err) {
      // ENOENT is the only expected cleanup error; others surface via warn — pinned by appcontrol-tempinput-cleanup.test.js
      if (!err || err.code !== "ENOENT") {
        console.warn(
          `[app-control] temp input cleanup failed (${(err?.code) || (err?.message) || "unknown"}): ${tmpIn}`,
        );
      }
    }
  }
}

module.exports = {
  // `scan` alias kept for existing callers (sdk/index.js, cliany-ollama-handlers.js)
  scan: scanHarnesses,
  executeHarness,
  executePython,
  callOllama,
  writeTempAndRun,
  isOllamaRunning,
};
