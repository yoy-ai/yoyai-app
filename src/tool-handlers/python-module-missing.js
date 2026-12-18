// python-module-missing.js — [P3-169] the TOOL lane's answer to
// `ModuleNotFoundError: No module named '<x>'`.
//
// Why this exists (separate from shell-hints' moduleNotFoundHint):
//   The python-backed creative tools run through ToolExecutor._runPythonFile,
//   which picks the interpreter ITSELF. GraceRoy 2026-11-01T09:35Z +
//   10:44Z: create_qrcode returned a raw traceback
//   (`ModuleNotFoundError: No module named 'qrcode'`) with zero recovery text,
//   so the turn ended with no QR and the model re-issued the identical call 69
//   minutes later. Worse, the shell lane's advice ("make /tmp/venv and install
//   there") CANNOT fix a tool call: the tool never looks at /tmp/venv. Only
//   YOY's own venv — the interpreter _pythonBin() probes — is consulted.
//   So the tool lane needs its own sentence: install into THAT venv, or the
//   tool keeps failing no matter what the shell did.
//
// Kept dependency-light on purpose: the distribution map is the one already
// vetted by shell-hints (P3-134), never a second copy that can drift.

const _DIST = (() => {
  try {
    const { MODULE_DISTRIBUTIONS } = require("../runtime/shell-hints");
    return MODULE_DISTRIBUTIONS || {};
  } catch (_) {
    if (global.YOY_DEBUG) console.warn("[python-module-missing] shell-hints unavailable:", _?.message);
    return {};
  }
})();

const _VENV = (() => {
  try {
    const { getVenvPython } = require("../runtime/python-resolver");
    return typeof getVenvPython === "function" ? getVenvPython() : null;
  } catch (_) {
    if (global.YOY_DEBUG) console.warn("[python-module-missing] resolver unavailable:", _?.message);
    return null;
  }
})();

const MISSING_MODULE_RE = /ModuleNotFoundError: No module named '([^']+)'/;

/**
 * Pull the missing import name out of a python stderr / traceback.
 * @param {string} text
 * @returns {string|null} the dotted module name, or null when the failure is
 *   not a missing-module import error (so callers leave other errors alone).
 */
function missingPythonModule(text) {
  const s = String(text || "");
  const m = s.match(MISSING_MODULE_RE);
  if (!m) return null;
  const name = String(m[1] || "").trim();
  if (!name) return null;
  return name;
}

/**
 * The distribution to install for an import name. Falls back to the root module
 * name, which is correct for the majority (qrcode, trimesh, openpyxl …).
 * @param {string} importName
 * @returns {{ root: string, dist: string }}
 */
function pythonDistributionFor(importName) {
  const raw = String(importName || "").trim();
  const root = raw.split(".")[0];
  const dist = _DIST[String(root).toLowerCase()] || root;
  return { root, dist };
}

/**
 * Actionable text for a missing module inside a python-backed TOOL call.
 *
 * Three facts the model cannot guess and keeps getting wrong:
 *   1. retrying the same call re-runs the same interpreter → identical failure;
 *   2. a /tmp/venv (the shell lane's fix) does not exist for this tool;
 *   3. the pip name is the DISTRIBUTION, not the import name.
 *
 * @param {string} importName module named by ModuleNotFoundError
 * @param {{ venvPython?: string|null, tool?: string }} [opts]
 * @returns {string}
 */
function describeMissingPythonModule(importName, opts = {}) {
  const raw = String(importName || "").trim() || "<module>";
  const { root, dist } = pythonDistributionFor(raw);
  const venv = opts.venvPython || _VENV || "~/Library/Application Support/YOY AI/system/venv/bin/python3";
  const tool = opts.tool ? `${opts.tool} ` : "";

  const parts = [];
  parts.push(
    `\`${root}\` is not installed for ANY python on this machine, so ${tool}this is machine state, ` +
      "not a bad call: the identical request re-runs the same interpreter and fails the same way.",
  );
  parts.push(
    `Install the PyPI distribution \`${dist}\` into YOY's own venv — \`${venv} -m pip install ${dist}\` — ` +
      "because that venv is the interpreter this tool probes for the module. " +
      "A `/tmp/venv` install or `-m pip install --user` will NOT fix a tool call " +
      "(PEP 668 refuses `--user` on Homebrew python as well).",
  );
  if (dist !== root) {
    parts.push(`\`${root}\` is the IMPORT name; \`pip install ${root}\` installs nothing or the wrong project.`);
  }
  parts.push(
    `Then re-run this exact call once. Until it is installed the tool cannot produce output — ` +
      `say so plainly instead of retrying, and use a tool that does not need \`${root}\`.`,
  );
  return parts.join(" ");
}

module.exports = {
  MISSING_MODULE_RE,
  missingPythonModule,
  pythonDistributionFor,
  describeMissingPythonModule,
};
