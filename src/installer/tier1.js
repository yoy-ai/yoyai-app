/**
 * tier1.js — YOY Tier 1 Tool Installer
 *
 * Silently installs background tools on first launch — no UI, no overlay.
 * Runs after the app is fully loaded so the user experiences zero delay.
 *
 * Tools installed:
 *   1. FFmpeg      — video/audio processing (~60 MB via brew)
 *   2. Mermaid CLI — diagram generation (~120 MB via npm)
 *   3. Python venv — YOY App Control harnesses + document engine (~50 MB)
 *
 * Ollama (local AI) is NOT installed here.
 * Local AI is an opt-in Advanced feature — user installs it deliberately.
 *
 * Install strategy (macOS):
 *   FFmpeg  → brew install ffmpeg | binary download from evermeet.cx
 *   mmdc    → npm install -g @mermaid-js/mermaid-cli
 *   Python  → python3 -m venv + pip install yoy-app-control packages
 *
 * Windows stubs present — Alex wires Windows paths in the windows branch.
 */

const { execFile, exec, spawn, execSync } = require("child_process");
// [win-sync w1148] probes are async from here on: execSync stalled the event loop 2-3.2s per boot
const { promisify } = require("util");
const execAsync = promisify(exec); // [FIX] execSync used at python-package probes
const path = require("path");
const os = require("os");
const boundary = require("../runtime/util/boundary-fs.js");
const https = require("https");
const logger = require("../runtime/logger.js");

// ── Paths via YOY runtime/paths.js ──────────────────────────────────────────
let _paths;
function getPath(key) {
  if (!_paths) {
    try {
      _paths = require("../runtime/paths.js");
    } catch {
      // optional: paths.js unavailable — getPath() returns null and callers degrade gracefully
      _paths = null;
    }
  }
  return _paths ? _paths.getPath(key) : null;
}

// ── Tool definitions ──────────────────────────────────────────────────────────
// NOTE: Ollama is NOT here. Local AI is an opt-in Advanced user feature.
const isWin = process.platform === "win32";

const TOOLS = [
  {
    id: "ffmpeg",
    name: "FFmpeg",
    icon: "🎬",
    desc: "Video & audio processing",
    size: "~60 MB",
    paths: isWin
      ? [
          // [fix INSTAL-01 follow-up] installer own destination must be detectable —
          // Windows installFFmpegWin() extracts to %APPDATA%\yoyai\system\bin\ffmpeg.exe
          path.join(
            process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"),
            "yoyai",
            "system",
            "bin",
            "ffmpeg.exe",
          ),
          path.join(process.env.ProgramFiles || "C:\\Program Files", "ffmpeg", "bin", "ffmpeg.exe"),
          path.join(os.homedir(), "AppData", "Local", "Programs", "ffmpeg", "bin", "ffmpeg.exe"),
          "C:\\ffmpeg\\bin\\ffmpeg.exe",
        ]
      : ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg"],
    versionCmd: ["ffmpeg", ["-version"]],
    versionRe: /ffmpeg version ([^\s]+)/,
  },
  {
    id: "mmdc",
    name: "Mermaid CLI",
    icon: "📊",
    desc: "Diagrams & charts from text",
    size: "~120 MB",
    paths: isWin
      ? [
          path.join(process.env.APPDATA || "", "npm", "mmdc.cmd"),
          path.join(process.env.ProgramFiles || "C:\\Program Files", "nodejs", "mmdc.cmd"),
        ]
      : ["/opt/homebrew/bin/mmdc", "/usr/local/bin/mmdc"],
    versionCmd: ["mmdc", ["--version"]],
    versionRe: /(\d+\.\d+\.\d+)/,
  },
];

// ── Python venv + YOY App Control pip packages ─────────────────────────────
// These are installed into {dataDir}/system/venv/ which capability-probe checks.
const VENV_PIP_PACKAGES = [
  // Document engine
  "python-docx", // DOCX / ODT creation
  "openpyxl", // XLSX / ODS creation
  "python-pptx", // PPTX / ODP creation
  "fpdf2", // PDF creation
  "odfpy", // [win-sync w1134b] genuine ODT/ODS/ODP output (create_document must not mislabel OOXML files)
  // [win-sync w1145] Creative tools the schemas advertise. Without these, create_qrcode and create_3d_model are
  // GUARANTEED failures on a fresh install — their deps were never provisioned anywhere.
  "qrcode", // create_qrcode (renders via PIL — the deep probe above guards interpreter choice)
  "trimesh", // create_3d_model (primitive generation + GLB/OBJ export; numpy rides along)
  "Pillow", // Image processing / editing
  // Voice AI — TTS + document extraction + language detection
  "kokoro-onnx>=0.4.0", // Kokoro TTS — 9 languages, 54 voices (Apache 2.0)
  "misaki>=0.1.0", // Chinese/Japanese G2P phonemization
  // Misaki transitive deps (not auto-installed by pip — runtime imports)
  "pypinyin>=0.51.0", // Chinese pinyin G2P (misaki.zh)
  "jieba>=0.42.1", // Chinese word segmentation (misaki.zh)
  "cn2an>=0.5.22", // Chinese number conversion (misaki.zh)
  "fugashi>=1.3.0", // Japanese morphological analyser (misaki.ja)
  "unidic-lite>=1.0.8", // Japanese dictionary (fugashi backend)
  "jaconv>=0.4.0", // Japanese character conversion (misaki.ja)
  "mojimoji>=0.0.12", // Zenkaku/Hankaku conversion (misaki.ja)
  "ordered-set>=4.1.0", // Ordered set (misaki.transcription)
  "num2words>=0.5.13", // Number-to-words (misaki.en)
  "g2pk2>=0.0.3", // Korean G2P (misaki.ko)
  "underthesea>=6.8.0", // Vietnamese NLP (misaki.vi)
  "phonemizer-fork>=3.3", // Phonemization backend (misaki.en)
  "markitdown>=0.1.0", // PDF/PPTX/DOCX → Markdown extraction
  "piper-tts>=1.2.0", // Piper TTS — offline neural synthesis (MIT)
  "langdetect>=1.0.9", // Language identification for TTS auto-routing
  // CLI-Anything harnesses (pip binary names) — symlinked to yoy-app-control-* after install
  "cli-anything-drawio",
  "cli-anything-blender",
  "cli-anything-inkscape",
  "cli-anything-libreoffice",
  "cli-anything-obs-studio",
  "cli-anything-audacity",
  "cli-anything-gimp",
];

// Mapping: pip binary name → YOY App Control binary name (clean branding)
const BINARY_SYMLINKS = {
  "cli-anything-drawio": "yoy-app-control-drawio",
  "cli-anything-blender": "yoy-app-control-blender",
  "cli-anything-inkscape": "yoy-app-control-inkscape",
  "cli-anything-libreoffice": "yoy-app-control-libreoffice",
  "cli-anything-obs-studio": "yoy-app-control-obs-studio",
  "cli-anything-audacity": "yoy-app-control-audacity",
  "cli-anything-gimp": "yoy-app-control-gimp",
};

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Run a quick `which <cmd>` or check known paths; returns binary path or null */
async function detectBinary(tool) {
  // 1. Check known paths directly (fast, no shell needed)
  for (const p of tool.paths || []) {
    if (boundary.exists(p)) return p;
  }
  // 2. Try `which` (slower but catches custom installs)
  try {
    const probe =
      process.platform === "win32" ? `where ${tool.versionCmd[0]} 2>nul` : `which ${tool.versionCmd[0]} 2>/dev/null`;
    const { stdout } = await execAsync(probe, { windowsHide: true, timeout: 3000 });
    const result = String(stdout || "").trim();
    if (result) return result;
  } catch {
    // expected: which/where probe miss — tool not on PATH, detectBinary() returns null
  }
  return null;
}

/** Get version string for a tool; returns null if not found */
async function getVersion(tool) {
  const bin = await detectBinary(tool);
  if (!bin) return null;
  try {
    const { stdout, stderr } = await execAsync(`"${bin}" ${tool.versionCmd[1].join(" ")} 2>&1`, {
      windowsHide: true,
      timeout: 5000,
    });
    const out = String(stdout || "") + String(stderr || "");
    const m = out.match(tool.versionRe);
    return m ? m[1] : "installed";
  } catch {
    return "installed";
  }
}

/** Detect all Tier 1 tools; returns status array */
async function detectAll() {
  // [win-sync w1148] parallel probe pass — the 30+ child processes no longer run back-to-back on the loop
  return Promise.all(
    TOOLS.map(async (tool) => {
      const version = await getVersion(tool);
      return {
        id: tool.id,
        name: tool.name,
        icon: tool.icon,
        desc: tool.desc,
        size: tool.size,
        status: version ? "ready" : "missing",
        version: version || null,
      };
    }),
  );
}

/** Check Homebrew availability */
function brewAvailable() {
  return boundary.exists("/opt/homebrew/bin/brew") || boundary.exists("/usr/local/bin/brew");
}

// ── Python venv detection & installation ────────────────────────────────────

/** Check if the YOY Python venv exists and is usable */
function detectVenv() {
  const venvPython = getPath("venvPython");
  if (!venvPython) return false;
  return boundary.exists(venvPython);
}

/** Check if a specific pip package is installed in the venv */
async function pipPackageInstalled(pkgName) {
  const venvPython = getPath("venvPython");
  if (!venvPython || !boundary.exists(venvPython)) return false;
  try {
    await execAsync(`"${venvPython}" -c "import ${pkgName.replace(/-/g, "_")}"`, {
      windowsHide: true,
      timeout: 3000,
    });
    return true;
  } catch {
    // For packages with CLI entry points (not importable), check via pip show
    try {
      const venvPip = getPath("venvPip");
      await execAsync(`"${venvPip}" show "${pkgName}"`, { windowsHide: true, timeout: 3000 });
      return true;
    } catch {
      return false;
    }
  }
}

/** Check if all VENV_PIP_PACKAGES are installed */
async function allPipPackagesInstalled() {
  const flags = await Promise.all(VENV_PIP_PACKAGES.map((pkg) => pipPackageInstalled(pkg)));
  return flags.every(Boolean);
}

/**
 * Create Python venv and install all pip packages.
 * This is the core of the YOY App Control system — without it,
 * all harness-based tools (Draw.io, Blender, Inkscape, etc.) are broken.
 */
async function installVenv(onLine) {
  const venvDir = getPath("venv");
  const venvPython = getPath("venvPython");
  const venvPip = getPath("venvPip");
  if (!venvDir || !venvPython) {
    throw new Error("Cannot determine venv path — runtime/paths.js not available");
  }

  // Find Python — cross-platform resolver
  let python3;
  try {
    const { findPython } = require("../runtime/python-resolver");
    python3 = findPython().bin;
  } catch (_) {
    // optional: python-resolver unavailable — fall back to well-known interpreter paths below
    python3 =
      ["/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/usr/bin/python3"].find((p) => boundary.exists(p)) ||
      (process.platform === "win32" ? "python" : "python3");
  }

  // Step 1: Create venv if it doesn't exist
  if (!boundary.exists(venvPython)) {
    onLine("Creating YOY Python environment...");
    boundary.mkdirp(path.dirname(venvDir));
    await spawnStream(python3, ["-m", "venv", venvDir], {}, onLine);
    onLine("Python venv created at " + venvDir);
  }

  // Step 2: Upgrade pip
  onLine("Upgrading pip...");
  await spawnStream(venvPython, ["-m", "pip", "install", "--upgrade", "pip"], {}, onLine);

  // Step 3: Install all YOY App Control packages
  onLine(`Installing ${VENV_PIP_PACKAGES.length} packages for YOY App Control...`);
  await spawnStream(venvPip, ["install", ...VENV_PIP_PACKAGES], {}, onLine);

  // Step 4: Verify key packages
  const keyImports = [
    "PIL",
    "docx",
    "openpyxl",
    "pptx",
    "fpdf",
    "kokoro_onnx",
    "langdetect",
    "qrcode",
    "trimesh",
    "odf",
  ]; // [w1134b] +odf // [win-sync w1145] + the two creative-tool deps
  const checks = await Promise.all(
    keyImports.map(async (mod) => {
      try {
        await execAsync(`"${venvPython}" -c "import ${mod}"`, { windowsHide: true, timeout: 3000 });
        return null;
      } catch {
        // expected: import probe failure — module counted as failed, warning surfaced below
        return mod;
      }
    }),
  );
  const failed = checks.filter(Boolean);

  if (failed.length > 0) {
    onLine(`⚠️ Some packages may not have installed correctly: ${failed.join(", ")}`);
  } else {
    onLine("✅ All YOY App Control packages installed");
  }

  // Step 5: Create symlinks cli-anything-* → yoy-app-control-* for clean branding
  const venvBin = getPath("venvBin");
  let symlinksCreated = 0;
  for (const [src, dst] of Object.entries(BINARY_SYMLINKS)) {
    const srcPath = path.join(venvBin, src);
    const dstPath = path.join(venvBin, dst);
    if (boundary.exists(srcPath) && !boundary.exists(dstPath)) {
      try {
        boundary.symlink(srcPath, dstPath);
        symlinksCreated++;
      } catch (e) {
        // non-fatal: branding symlink is optional — failure surfaced via onLine warning below
        onLine(`⚠️ Could not create symlink ${dst}: ${e.message}`);
      }
    } else if (boundary.exists(dstPath)) {
      symlinksCreated++; // already exists
    }
  }
  if (symlinksCreated > 0) {
    onLine(`✅ ${symlinksCreated} YOY App Control harnesses linked`);
  }
}

/** Spawn a long-running command and stream output lines to onLine callback */
function spawnStream(cmd, args, opts, onLine) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true, ...opts, shell: false });
    let buf = "";
    const handle = (data) => {
      buf += data.toString();
      const lines = buf.split("\n");
      buf = lines.pop();
      for (const l of lines) {
        if (l.trim()) onLine(l.trim());
      }
    };
    child.stdout.on("data", handle);
    child.stderr.on("data", handle);
    child.on("close", (code) => {
      if (buf.trim()) onLine(buf.trim());
      if (code === 0) resolve();
      else reject(new Error(`Exit ${code}`));
    });
    child.on("error", reject);
  });
}

// ── macOS install strategies ──────────────────────────────────────────────────

async function installFFmpegMac(onLine) {
  if (brewAvailable()) {
    onLine("Using Homebrew to install FFmpeg...");
    await spawnStream(
      "/opt/homebrew/bin/brew",
      ["install", "ffmpeg"],
      { env: { ...process.env, HOMEBREW_NO_AUTO_UPDATE: "1", HOMEBREW_NO_ANALYTICS: "1" } },
      onLine,
    );
  } else {
    // Download prebuilt binary from evermeet.cx
    onLine("Downloading FFmpeg binary...");
    const binDir = path.join(os.homedir(), "Library", "Application Support", "yoyai", "system", "bin");
    boundary.mkdirp(binDir);
    const dest = path.join(binDir, "ffmpeg");
    await downloadFile("https://evermeet.cx/ffmpeg/getrelease/ffmpeg/zip", dest + ".zip", onLine);
    onLine("Extracting FFmpeg...");
    await spawnStream("unzip", ["-o", "-q", dest + ".zip", "-d", binDir], {}, onLine);
    boundary.chmod(dest, "755");
    onLine("FFmpeg extracted to " + binDir);
  }
}

async function installMmdcMac(onLine) {
  onLine("Installing Mermaid CLI via npm...");
  // Try npm in PATH
  const npmBin = ["/opt/homebrew/bin/npm", "/usr/local/bin/npm"].find((p) => boundary.exists(p)) || "npm";
  await spawnStream(npmBin, ["install", "-g", "@mermaid-js/mermaid-cli"], {}, onLine);
}

// ── Windows stubs (Alex wires in windows branch) ──────────────────────────────
async function installFFmpegWin(onLine) {
  onLine("[Windows] Install FFmpeg: winget install ffmpeg OR download from gyan.dev");
  throw new Error("Windows FFmpeg install not yet implemented — see windows branch");
}
async function installMmdcWin(onLine) {
  onLine("[Windows] npm install -g @mermaid-js/mermaid-cli");
  throw new Error("Windows mmdc install not yet implemented — see windows branch");
}

// ── File download helper ──────────────────────────────────────────────────────
function downloadFile(url, dest, onLine, _redirects) {
  // [fix INSTAL-01] follow HTTP redirects (gyan.dev 303s to the real zip) and
  // reject non-2xx instead of silently saving an empty file
  const redirects = _redirects || 0;
  if (redirects > 5) return Promise.reject(new Error("Too many redirects"));
  return new Promise((resolve, reject) => {
    // W53: 60s INACTIVITY cap (not total) — a stalled CDN used to hang the install
    // forever with the progress line frozen at whatever % it reached.
    https
      .get(url, { timeout: 60000 }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          const next = new URL(res.headers.location, url).toString();
          downloadFile(next, dest, onLine, redirects + 1).then(resolve, reject);
          return;
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          reject(new Error("HTTP " + res.statusCode + " for " + url));
          return;
        }
        const file = boundary.createWriteStream(dest);
        let downloaded = 0;
        const total = parseInt(res.headers["content-length"] || "0", 10);
        res.on("data", (chunk) => {
          downloaded += chunk.length;
          file.write(chunk);
          if (total > 0) onLine(`Downloading... ${Math.round((downloaded / total) * 100)}%`);
        });
        res.on("end", () => {
          file.close(resolve);
        });
        res.on("error", reject);
      })
      .on("error", reject);
  });
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Install a single tool. Calls onProgress({ phase, message, percent }) repeatedly.
 * Returns { ok: true } or { ok: false, error }.
 */
async function installTool(toolId, onProgress) {
  const tool = TOOLS.find((t) => t.id === toolId);
  if (!tool) return { ok: false, error: `Unknown tool: ${toolId}` };

  // Double-check — might already be installed
  if (getVersion(tool)) return { ok: true, skipped: true, message: "Already installed" };

  const isMac = process.platform === "darwin";
  const isWin = process.platform === "win32";

  const onLine = (msg) => onProgress({ phase: "install", message: msg, percent: null, toolId });

  try {
    if (toolId === "ffmpeg") {
      if (isMac) await installFFmpegMac(onLine);
      else if (isWin) await installFFmpegWin(onLine);
      else await spawnStream("sudo", ["apt-get", "install", "-y", "ffmpeg"], {}, onLine);
    } else if (toolId === "mmdc") {
      if (isWin) await installMmdcWin(onLine);
      else await installMmdcMac(onLine);
    }

    // Verify install succeeded
    const version = getVersion(tool);
    if (version) {
      onProgress({ phase: "done", message: `${tool.name} installed (${version})`, percent: 100, toolId });
      return { ok: true, version };
    } else {
      return { ok: false, error: `${tool.name} install completed but binary not found. Restart YOY to retry.` };
    }
  } catch (e) {
    return { ok: false, error: `${tool.name} install failed: ${e.message}` };
  }
}

/**
 * Install all missing Tier 1 tools in sequence.
 * onProgress({ toolId, phase, message, percent, totalPercent })
 */
async function installAll(onProgress) {
  const results = await detectAll();
  const missing = results.filter((r) => r.status === "missing");

  if (missing.length === 0) {
    onProgress({ phase: "complete", message: "All tools already installed", totalPercent: 100 });
    return results;
  }

  let done = 0;
  for (const tool of missing) {
    onProgress({
      toolId: tool.id,
      phase: "start",
      message: `Installing ${tool.name}...`,
      totalPercent: Math.round((done / missing.length) * 100),
    });
    const result = await installTool(tool.id, onProgress);
    done++;
    if (!result.ok) {
      onProgress({
        toolId: tool.id,
        phase: "error",
        message: result.error,
        totalPercent: Math.round((done / missing.length) * 100),
      });
    } else {
      onProgress({
        toolId: tool.id,
        phase: "done",
        message: `${tool.name} ready`,
        totalPercent: Math.round((done / missing.length) * 100),
      });
    }
  }

  onProgress({ phase: "complete", message: "Setup complete", totalPercent: 100 });
  return await detectAll();
}

/**
 * silentInstall — called once on first app launch from main.js.
 * Detects missing tools and installs them fully in the background.
 * No UI, no overlay, no user interruption.
 * Logs progress to console only.
 *
 * @param {object} config   — YOY config (checks installerComplete flag)
 * @param {function} onDone — optional callback({ results }) when finished
 */
async function silentInstall(config, onDone, saveConfig) {
  // Only run once — after that installerComplete=true skips it
  //
  // [win-sync w1148] THE BUG: the flag was read here but never WRITTEN anywhere, so the full probe pass ran
  // at EVERY boot (30+ child processes; execSync stalls now gone, but the work itself was pure repeat). It is
  // persisted below, gated on the venv — the app-control foundation. A failed venv leaves it unset so the
  // next boot retries, instead of permanently claiming success.
  if (config?.installerComplete) return;

  const tools = await detectAll();
  const missing = tools.filter((t) => t.status === "missing");

  const venvNeeded = !detectVenv() || !(await allPipPackagesInstalled());

  if (missing.length === 0 && !venvNeeded) {
    logger.debug("[Installer] ✅ All background tools already present (FFmpeg + Mermaid + Python venv)");
    return;
  }

  const labels = [...missing.map((t) => t.name)];
  if (venvNeeded) labels.push("Python venv (YOY App Control)");
  logger.debug(`[Installer] 🔧 Silent background install starting: ${labels.join(", ")}`);

  const results = [];
  for (const tool of missing) {
    try {
      logger.debug(`[Installer] Installing ${tool.name} (${tool.size})...`);
      const result = await installTool(tool.id, ({ message }) => {
        if (message) logger.debug(`[Installer:${tool.id}] ${message}`);
      });
      results.push({ id: tool.id, ...result });
      if (result.ok) {
        logger.debug(`[Installer] ✅ ${tool.name} installed successfully`);
      } else {
        console.warn(`[Installer] ⚠️ ${tool.name} install failed (non-fatal): ${result.error}`);
      }
    } catch (e) {
      console.warn(`[Installer] ⚠️ ${tool.name} exception (non-fatal): ${e.message}`);
      results.push({ id: tool.id, ok: false, error: e.message });
    }
  }

  // ── Python venv + YOY App Control pip packages ──
  if (venvNeeded) {
    try {
      logger.debug("[Installer] Setting up Python venv + YOY App Control packages...");
      await installVenv((msg) => logger.debug(`[Installer:venv] ${msg}`));
      results.push({ id: "venv", ok: true, version: "installed" });
      logger.debug("[Installer] ✅ Python venv + YOY App Control packages installed");
    } catch (e) {
      console.warn(`[Installer] ⚠️ Python venv setup failed (non-fatal): ${e.message}`);
      results.push({ id: "venv", ok: false, error: e.message });
    }
  }

  // [win-sync w1148] persist the once-flag only when the foundation actually exists
  const venvOk = detectVenv();
  if (venvOk && typeof saveConfig === "function") {
    try {
      config.installerComplete = true;
      saveConfig(config);
      logger.debug("[Installer] ✅ installerComplete persisted — future boots skip the probe pass");
    } catch (e) {
      console.warn("[Installer] ⚠️ could not persist installerComplete (will re-probe next boot):", e.message);
    }
  } else if (!venvOk) {
    logger.debug("[Installer] venv absent — installerComplete deliberately left unset so the next boot retries");
  }

  if (onDone) onDone({ results });
  logger.debug("[Installer] 🏁 Silent install complete");
}

module.exports = {
  silentInstall,
  installVenv, // [installer-deps 2026-12-05] exported for the components IPC retrigger
  TOOLS,
  // [win-sync w1148] exported for tests + IPC surface reuse
  detectAll,
  pipPackageInstalled,
  allPipPackagesInstalled,
};
