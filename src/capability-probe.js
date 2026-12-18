/**
 * capability-probe.js — YOY Runtime Capability Validation
 *
 * Runs at startup (and on demand via yoy_health_check).
 * Probes each feature path and marks it:
 *   "available"    — tested and confirmed working
 *   "degraded"     — binary/dep exists but not fully verified
 *   "unavailable"  — missing binary, package, or permission
 *
 * Issues addressed:
 *   #2  — Runtime tool support must match product promise
 *   #5  — Built-in self-diagnostic mode
 *   #12 — Hidden dependency registry
 *   #13 — Per-capability reliability scoring
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const logger = require('./runtime/logger.js');
const { execSync } = require("child_process");

// ── Failure taxonomy constants (Issue #16) ────────────────────────────────
const FAIL = {
  UNSUPPORTED: "unsupported",
  UNAVAILABLE: "unavailable",
  DEPENDENCY_MISSING: "dependency_missing",
  PERMISSION_DENIED: "permission_denied",
  TIMED_OUT: "timed_out",
  PARTIAL_SUCCESS: "partial_success",
  VERIFICATION_FAILED: "verification_failed",
  INVALID_INPUT: "invalid_input",
  UNSAFE: "unsafe_to_execute",
};

// ── Error source labels (Issue #22) ──────────────────────────────────────
// Classifies WHERE a failure came from so users and engineers can act appropriately
const ERROR_SOURCE = {
  ASSISTANT_REASONING: "assistant_reasoning", // AI logic error — rethink prompt
  TOOL_RUNTIME: "tool_runtime", // tool executor layer crashed
  LOCAL_ENVIRONMENT: "local_environment", // missing binary/library/OS permission
  EXTERNAL_WEB: "external_web", // web fetch/API call failed
  PERMISSION_SECURITY: "permission_security", // blocked by security gate
  USER_INPUT: "user_input", // invalid args or bad input
  EXTERNAL_API: "external_api", // third-party API error (OpenAI etc)
};

// Humanise error source for user-facing messages
const ERROR_SOURCE_LABEL = {
  assistant_reasoning: "🧠 AI reasoning issue",
  tool_runtime: "⚙️ Tool runtime error",
  local_environment: "💻 Local environment issue",
  external_web: "🌐 Web / network issue",
  permission_security: "🔒 Permission / security block",
  user_input: "📝 Invalid input",
  external_api: "☁️ External API error",
};

// ── Constants ─────────────────────────────────────────────────────────────
const { getPath } = require("./runtime/paths.js");
const VENV_PYTHON = getPath("venvPython");
const VENV_BIN = getPath("venvBin");

// Singleton probe result (populated on first run)
let _probeResult = null;
let _probeTs = 0;
const PROBE_TTL_MS = 5 * 60 * 1000; // re-probe after 5 min

// ── Helpers ───────────────────────────────────────────────────────────────
function tryExec(cmd, opts = {}) {
  try {
    execSync(cmd, { windowsHide: true, stdio: "pipe", timeout: opts.timeout || 2000 });
    return true;
  } catch {
    return false;
  }
}

function binExists(name) {
  return fs.existsSync(path.join(VENV_BIN, name));
}

// ROOT-CAUSE FIX (2026-09-25): probing ONLY the instance venv reported
// "dependency_missing" whenever that venv was partial — even though a complete
// venv (app data dir) or the system Python already had the module. Probe a
// candidate chain so capability detection reflects what can actually run.
const PY_CANDIDATES = (() => {
  const list = [];
  try { if (VENV_PYTHON) list.push(VENV_PYTHON); } catch (_) { /* non-fatal: venv python optional — probe chain continues without it */ }
  try {
    const _os = require("os");
    const _appData = process.platform === "win32"
      ? path.join(process.env.APPDATA || _os.homedir(), "YOY AI")
      : process.platform === "darwin"
        ? path.join(_os.homedir(), "Library", "Application Support", "YOY AI")
        : path.join(_os.homedir(), ".config", "YOY AI");
    list.push(process.platform === "win32"
      ? path.join(_appData, "system", "venv", "Scripts", "python.exe")
      : path.join(_appData, "system", "venv", "bin", "python3"));
  } catch (_) { /* non-fatal: app-data venv path optional — fall back to system pythons */ }
  list.push("/opt/homebrew/bin/python3", "/usr/local/bin/python3", "python3");
  return list.filter(Boolean);
})();

function pyImport(pkg) {
  for (const bin of PY_CANDIDATES) {
    try {
      if (bin.indexOf("/") !== -1 && !fs.existsSync(bin)) continue;
      execSync(`"${bin}" -c "import ${pkg}"`, { windowsHide: true, stdio: "pipe", timeout: 3000 });
      return true;
    } catch (_) { /* non-fatal: import probe failed on this candidate — try next */ }
  }
  return false;
}

function status(ok, reason) {
  return ok ? { status: "available" } : { status: "unavailable", reason };
}

// ── Main probe ────────────────────────────────────────────────────────────
async function runProbe() {
  const now = Date.now();
  if (_probeResult && now - _probeTs < PROBE_TTL_MS) return _probeResult;

  const results = {};

  // ── Python / venv ────────────────────────────────────────────────────
  const hasVenv = fs.existsSync(VENV_PYTHON);
  results.venv_python = status(hasVenv, "yoy-app-control-venv not found");

  // ── Document formats ─────────────────────────────────────────────────
  // [win-sync w1134d] The `hasVenv &&` prefix refused a working path: pyImport() already walks the whole
  // candidate chain (instance venv → app-data venv → system pythons), so gating on the instance venv alone meant
  // "docx is unavailable" while a complete venv one step down could build the file. Live failure that motivated
  // this on Windows: create_document(odt) rejected with "odfpy not in venv" although the resolver had odfpy.
  const hasPythonDocx = pyImport("docx");
  const hasOpenpyxl = pyImport("openpyxl");
  const hasPptx = pyImport("pptx");
  // PDF: fpdf2 is the primary PDF engine (no LibreOffice needed on macOS)
  // LibreOffice is a bonus fallback for richer layout
  const hasFpdf2 = pyImport("fpdf");
  // [win-sync w1134b] OpenDocument output is odfpy's job now — reporting it as "python-docx missing" would be a
  // lie in the other direction (the honest failure message names the module the user must install).
  const hasOdfpy = pyImport("odf");
  const hasLibreOffice = tryExec("which soffice", { timeout: 1000 }) || binExists("yoy-app-control-libreoffice");

  results.doc_docx = status(hasPythonDocx, FAIL.DEPENDENCY_MISSING + ": python-docx not in any python on the chain");
  results.doc_odt = status(hasOdfpy, FAIL.DEPENDENCY_MISSING + ": odfpy not available (needed for real ODT/ODS/ODP)");
  results.doc_xlsx = status(hasOpenpyxl, FAIL.DEPENDENCY_MISSING + ": openpyxl not in any python on the chain");
  results.doc_ods = status(hasOdfpy, FAIL.DEPENDENCY_MISSING + ": odfpy not available (needed for real ODT/ODS/ODP)");
  results.doc_pptx = status(hasPptx, FAIL.DEPENDENCY_MISSING + ": python-pptx not in any python on the chain");
  results.doc_odp = status(hasOdfpy, FAIL.DEPENDENCY_MISSING + ": odfpy not available (needed for real ODT/ODS/ODP)");
  // PDF uses fpdf2 (pure Python) — no LibreOffice required
  results.doc_pdf = status(hasFpdf2, FAIL.DEPENDENCY_MISSING + ": fpdf2 not in any python on the chain (pip install fpdf2)");
  if (results.doc_pdf.status === "available") {
    results.doc_pdf.note = "fpdf2 (pure Python) — no LibreOffice needed";
  }

  // ── Diagrams ─────────────────────────────────────────────────────────
  // Note: YOY App Control binaries in venv use internal naming (venv is a symlink)
  const hasMmdc =
    tryExec(`"${path.join(VENV_BIN, "mmdc")}" --version`, { timeout: 1000 }) ||
    tryExec(process.platform === "win32" ? "where mmdc" : "which mmdc", { timeout: 1000 }) ||
    (process.platform !== "win32" && fs.existsSync("/opt/homebrew/bin/mmdc")) ||
    fs.existsSync(process.platform === "win32" ? "C:\\Program Files\\nodejs\\mmdc.cmd" : "/opt/homebrew/bin/mmdc") ||
    tryExec("mmdc --version", { timeout: 2000 });
  const hasDrawio = binExists("yoy-app-control-drawio");
  const hasInkscape = binExists("yoy-app-control-inkscape");
  results.diagram_mermaid = status(hasMmdc, FAIL.UNAVAILABLE + ": mmdc (Mermaid CLI) not found");
  results.diagram_drawio = status(hasDrawio, FAIL.UNAVAILABLE + ": YOY Diagram module not installed");
  results.svg_inkscape = status(hasInkscape, FAIL.UNAVAILABLE + ": YOY SVG module not installed");

  // ── Image editing ────────────────────────────────────────────────────
  const hasPillow = pyImport("PIL"); // [win-sync w1134d] same chain rule: a broken instance venv must not hide a working Pillow
  results.image_edit = status(hasPillow, FAIL.DEPENDENCY_MISSING + ": Pillow not in any python on the chain");

  // ── Ollama / local AI ────────────────────────────────────────────────
  const hasOllama = tryExec("which ollama", { timeout: 1000 }) || fs.existsSync("/usr/local/bin/ollama");
  results.local_ai_ollama = status(hasOllama, FAIL.UNAVAILABLE + ": ollama binary not found");

  // ── Screen capture ───────────────────────────────────────────────────
  // macOS: screencapture always available; actual permission checked at runtime
  const isMac = os.platform() === "darwin";
  results.screenshot = {
    status: isMac ? "available" : "degraded",
    note: isMac ? "screencapture available; macOS permission required on first use" : "non-mac platform",
    sensitive: true,
  };

  // ── Clipboard ────────────────────────────────────────────────────────
  results.clipboard = {
    status: isMac ? "available" : "degraded",
    note: "pbcopy/pbpaste (macOS); privacy-sensitive action",
    sensitive: true,
  };

  // ── Web browser (Playwright) ─────────────────────────────────────────
  const hasPlaywright = (() => {
    try {
      require.resolve("playwright");
      return true;
    } catch {
      return false;
    }
  })();
  results.web_browser = status(hasPlaywright, FAIL.DEPENDENCY_MISSING + ": playwright not installed");

  // ── AppControl (create_app_tool) ─────────────────────────────────────
  results.app_control = status(isMac, "AppControl requires macOS");

  // ── Summary ──────────────────────────────────────────────────────────
  const all = Object.values(results);
  const avail = all.filter((r) => r.status === "available").length;
  const degrad = all.filter((r) => r.status === "degraded").length;
  const unavail = all.filter((r) => r.status === "unavailable").length;

  const probe = {
    ts: now,
    summary: { total: all.length, available: avail, degraded: degrad, unavailable: unavail },
    capabilities: results,
  };

  _probeResult = probe;
  _probeTs = now;

  logger.debug(`[Capability Probe] ${avail}/${all.length} available | ${degrad} degraded | ${unavail} unavailable`);
  return probe;
}

// ── Quick lookup (sync, cached) ───────────────────────────────────────────
function isAvailable(capKey) {
  if (!_probeResult) return null; // not probed yet
  const cap = _probeResult.capabilities[capKey];
  return cap ? cap.status === "available" : null;
}

// ── Document-format preflight (Issue #7 — proactive, not reactive) ────────
function documentFormatPreflight(format) {
  const capMap = {
    docx: "doc_docx",
    odt: "doc_odt",
    xlsx: "doc_xlsx",
    ods: "doc_ods",
    pptx: "doc_pptx",
    odp: "doc_odp",
    pdf: "doc_pdf",
  };
  const key = capMap[format];
  if (!key) return { ok: false, reason: `Unknown format: ${format}. Supported: docx, odt, xlsx, ods, pptx, odp, pdf` };
  if (!_probeResult) return { ok: true, note: "capability probe not yet run" }; // safe default
  const cap = _probeResult.capabilities[key];
  if (!cap || cap.status === "unavailable") {
    return { ok: false, reason: cap ? cap.reason : "capability unknown", failCode: FAIL.DEPENDENCY_MISSING };
  }
  return { ok: true };
}

// ── Format probe result as readable report ────────────────────────────────
function formatReport(probe) {
  if (!probe) return "No probe data yet. Run yoy_health_check first.";

  const lines = [
    "## YOY Capability Health Report",
    `Probed at: ${new Date(probe.ts).toLocaleString()}`,
    `Summary: ${probe.summary.available} available | ${probe.summary.degraded} degraded | ${probe.summary.unavailable} unavailable`,
    "",
    "### Capability Status",
  ];

  for (const [key, cap] of Object.entries(probe.capabilities)) {
    const icon = cap.status === "available" ? "✅" : cap.status === "degraded" ? "⚠️" : "❌";
    const note = cap.reason ? ` — ${cap.reason}` : cap.note ? ` — ${cap.note}` : "";
    const sensitive = cap.sensitive ? " 🔒 sensitive" : "";
    lines.push(`${icon} ${key}${sensitive}${note}`);
  }

  lines.push("");
  if (probe.summary.unavailable > 0) {
    lines.push("### Action Required");
    for (const [key, cap] of Object.entries(probe.capabilities)) {
      if (cap.status === "unavailable") {
        lines.push(`- **${key}**: ${cap.reason}`);
      }
    }
  }

  return lines.join("\n");
}

module.exports = {
  runProbe,
  isAvailable,
  documentFormatPreflight,
  formatReport,
  FAIL,
  ERROR_SOURCE,
  };
