/**
 * MarkItDown Normaliser
 * ─────────────────────────────────────────────────────────────────────────────
 * Converts documents to structured Markdown via Microsoft's markitdown Python
 * package. Preserves headings, tables, bullet lists, and slide structure that
 * raw text extraction destroys — giving the LLM better context and producing
 * higher-quality vector embeddings.
 *
 * Supported: PDF, PPTX, PPT, DOCX, DOC, EPUB, XLSX, XLS, HTML, CSV
 * Skipped:   image / audio / video — YOY's own workers handle those better.
 *
 * TWO MODES (automatic, transparent to callers):
 *
 *   1. SHARED WORKER (preferred) — routes requests to the already-running
 *      YOY Python worker (kokoro-worker.py) via the function reference set
 *      by main.js after worker startup. Zero subprocess overhead; Python and
 *      markitdown are already loaded in memory.
 *
 *   2. SUBPROCESS FALLBACK — spawns a fresh python3 process per file.
 *      Used automatically when the shared worker is not yet wired up
 *      (e.g. during unit tests, or before worker has started).
 *
 * Callers never need to know which mode is active. The API is identical.
 */

const { spawn } = require("child_process");
const path = require("path");
const logger = require("../logger.js");
const boundary = require("../util/boundary-fs");

// ── Extensions handled by MarkItDown (skip image/audio/video) ───────────────
const SUPPORTED_EXTS = new Set(["pdf", "pptx", "ppt", "docx", "doc", "epub", "xlsx", "xls", "html", "htm", "csv"]);

// ── Python binary resolution order (cross-platform) ─────────────────────────
// MARKITDOWN_PYTHON env override → python-resolver (bundled/venv) → system PATH
// python-resolver runs FIRST so a bare "python" (Windows Store alias) is never
// the preferred probe target.
const { findPython: _resolvePython } = require("../python-resolver"); // rename: local async findPython() below

function _pythonCandidates() {
  const resolved = _resolvePython(); // { bin, source } — never throws
  const cands = [
    process.env.MARKITDOWN_PYTHON,
    process.env.KOKORO_PYTHON, // reuse Kokoro override if set
    resolved && resolved.source !== "fallback" ? resolved.bin : null, // bundled → venv → env
  ];
  // System PATH last. On win32 real "python3" is probed before the Store alias
  // "python"; the markitdown probe below rejects the alias regardless (non-zero exit).
  cands.push(
    process.platform === "win32"
      ? ["python3", "python"]
      : ["/usr/local/bin/python3", "/opt/homebrew/bin/python3", "/usr/bin/python3", "python3"],
  );
  return [...new Set(cands.filter(Boolean))];
}

// ── Shared worker reference (set by main.js after Python worker starts) ─────
// When set, normalise() routes via the long-running YOY Python worker instead
// of spawning a fresh subprocess per file. Transparent to all callers.
let _sharedWorkerFn = null; // async (filePath) => { success, markdown?, error? }

/**
 * Wire up the shared Python worker.
 * Called by main.js after the worker reports "markitdown: true" in its init message.
 * @param {function} fn
 */
function setWorkerFn(fn) {
  _sharedWorkerFn = typeof fn === "function" ? fn : null;
}

// ── Module-level cache: probe once per process ───────────────────────────────
let _resolvedPython = null; // string | null after first probe
let _probePromise = null; // deduplicate concurrent calls to findPython()

/**
 * Find a Python binary that has markitdown installed.
 * Probes in PYTHON_CANDIDATES order; result is cached for the process lifetime.
 * @returns {Promise<string|null>}
 */
async function findPython() {
  if (_resolvedPython !== null) return _resolvedPython || null;
  if (_probePromise) return _probePromise;

  _probePromise = (async () => {
    for (const candidate of _pythonCandidates()) {
      const ok = await new Promise((res) => {
        const p = spawn(candidate, ["-c", "from markitdown import MarkItDown; print('ok')"], {
          timeout: 8000,
          stdio: ["ignore", "pipe", "ignore"],
          windowsHide: true,
        });
        let out = "";
        p.stdout.on("data", (d) => (out += d.toString()));
        p.on("close", (code) => res(code === 0 && out.includes("ok")));
        p.on("error", () => res(false));
      });
      if (ok) {
        _resolvedPython = candidate;
        logger.debug(`[MarkItDown] ✅ Python found: ${candidate}`);
        return candidate;
      }
    }
    _resolvedPython = ""; // empty string = "checked, not found"
    logger.debug("[MarkItDown] ⚠️  markitdown Python package not found — normaliser disabled");
    return null;
  })().catch((err) => {
    // Never cache a REJECTED probe: one unexpected throw used to poison every
    // later normalise() call for the lifetime of the process.
    logger.debug(`[MarkItDown] Python probe failed: ${err?.message || err}`);
    _resolvedPython = "";
    return null;
  });

  return _probePromise;
}

/**
 * @param {string} filePath
 * @returns {boolean}
 */
function supportsFile(filePath) {
  const e = path.extname(filePath).toLowerCase().replace(".", "");
  return SUPPORTED_EXTS.has(e);
}

/**
 * Convert a file to Markdown.
 *
 * @param {string}  filePath
 * @param {object}  [opts]
 * @param {number}  [opts.timeoutMs=30000]   — per-file subprocess timeout
 * @param {number}  [opts.maxChars=0]        — truncate output if > 0
 * @returns {Promise<{success:boolean, markdown?:string, error?:string}>}
 */
async function normalise(filePath, opts = {}) {
  const { timeoutMs = 30_000, maxChars = 0 } = opts;

  if (!boundary.exists(filePath)) {
    return { success: false, error: "file-not-found" };
  }
  if (!supportsFile(filePath)) {
    return { success: false, error: `unsupported-ext: ${path.extname(filePath)}` };
  }

  // ── Shared worker path (preferred) ───────────────────────────────────────
  // Routes via the already-running YOY Python process — no spawn overhead.
  if (_sharedWorkerFn) {
    try {
      const result = await _sharedWorkerFn(path.resolve(filePath));
      if (result && (result.success || result.error)) {
        // Apply maxChars truncation if needed (worker returns full text)
        if (result.success && result.markdown && maxChars > 0 && result.markdown.length > maxChars) {
          return {
            success: true,
            markdown: result.markdown.slice(0, maxChars) + "\n\n...[MarkItDown output truncated]",
          };
        }
        return result;
      }
    } catch (workerErr) {
      // Worker call failed — fall through to subprocess, but leave a trace: a
      // fully silent fallback here hid a broken worker bridge with no signal.
      logger.debug(`[MarkItDown] Shared worker failed, using subprocess: ${workerErr?.message || workerErr}`);
    }
  }

  // ── Subprocess fallback ───────────────────────────────────────────────────
  const python = await findPython();
  if (!python) {
    return { success: false, error: "markitdown-not-installed" };
  }

  // Inline Python script — avoids temp-file creation; cross-platform safe
  // Uses sys.argv[1] so filePath is passed as an argument (handles spaces/unicode)
  const script = [
    "import sys",
    "from markitdown import MarkItDown",
    "md = MarkItDown()",
    "result = md.convert(sys.argv[1])",
    "print(result.text_content, end='')",
  ].join("; ");

  return new Promise((resolve) => {
    // Use absolute path and pass as argv to handle spaces and Unicode filenames
    const proc = spawn(python, ["-c", script, path.resolve(filePath)], {
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: "utf-8" },
    });

    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (d) => (stdout += d.toString("utf-8")));
    proc.stderr.on("data", (d) => (stderr += d.toString("utf-8")));

    proc.on("close", (code) => {
      const md = stdout.trim();
      if (code !== 0 || !md) {
        const errSnippet = stderr.trim().slice(0, 200);
        resolve({ success: false, error: errSnippet || `exit-${code}` });
        return;
      }
      const final =
        maxChars > 0 && md.length > maxChars ? md.slice(0, maxChars) + "\n\n...[MarkItDown output truncated]" : md;
      resolve({ success: true, markdown: final });
    });

    proc.on("error", (e) => {
      resolve({ success: false, error: e.message });
    });
  });
}

/**
 * Warm-up call: resolves Python path so the first real request has no delay.
 * Call once at startup (non-blocking).
 */
function warmUp() {
  // intentional best-effort: warm-up is optional; keep the bounded trail so a
  // failed probe is diagnosable from logs (w1110-a65 anti-silent doctrine)
  findPython().catch((e) => {
    logger.debug(`[MarkItDown] warmUp probe failed: ${String((e && e.message) || e).slice(0, 200)}`);
  });
}

module.exports = { normalise, findPython, warmUp, setWorkerFn, SUPPORTED_EXTS };
