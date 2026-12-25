// Bob — a 3D modeling + CPU path tracing engine built for AI agents.
// MIT licensed, ~1.1 MB single binary, no dependencies.
// Source: https://github.com/Bndrwe/bob  (v1.2.1, SHA256 pinned in resources/bob/SHA256SUMS)
//
// Why this exists: the legacy `create_3d_model` path builds a trimesh primitive
// from keywords ("box 2x1x3") and cannot render, cannot check watertightness and
// cannot self-correct. Bob takes a Bob-Pipe script, reports per-part checks
// (faces / watertight / volume / bbox) and renders PNG with a CPU path tracer —
// so the agent can write → read checks → fix → render in one loop.
//
// This module is the ONLY owner of the Bob binary: resolution, eval, spec.
"use strict";

const path = require("path");
const fs = require("fs");
const { execFile } = require("child_process");

const BOB_VERSION = "1.2.1";
const DEFAULT_TIMEOUT_MS = 120000;
const MAX_BUFFER = 4 * 1024 * 1024;

/** Platform directory + file name under resources/bob/ (same layout the retired gh CLI used). */
function _platformDir() {
  if (process.platform === "darwin")
    return { dir: process.arch === "arm64" ? "darwin-arm64" : "darwin-amd64", name: "bob" };
  if (process.platform === "linux") return { dir: "linux-x64", name: "bob" };
  if (process.platform === "win32") return { dir: "win-x64", name: "bob.exe" };
  return null;
}

/**
 * Absolute path of the vendored Bob binary, or null when this platform has none.
 * Never throws: a missing binary degrades to the legacy trimesh path.
 */
function bobBinaryPath() {
  const plat = _platformDir();
  if (!plat) return null;
  const roots = [
    path.join(__dirname, "..", "..", "resources", "bob"), // src/runtime → repo root (dev + asar)
    process.resourcesPath ? path.join(process.resourcesPath, "bob") : null, // packaged: extraResources → <Resources>/bob
    path.join(process.cwd(), "resources", "bob"),
  ].filter(Boolean);
  for (const root of roots) {
    const candidate = path.join(root, plat.dir, plat.name);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function bobAvailable() {
  return bobBinaryPath() !== null;
}

/** Run Bob with args, feeding `stdin` when provided. Never throws. */
function _runBob(args, { stdin = null, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const bin = bobBinaryPath();
  if (!bin) return Promise.resolve({ ok: false, output: "", error: "Bob binary not vendored for this platform." });
  return new Promise((resolve) => {
    let child;
    try {
      child = execFile(bin, args, { timeout: timeoutMs, maxBuffer: MAX_BUFFER }, (err, stdout, stderr) => {
        const output = `${stdout || ""}${stderr || ""}`.trim();
        if (err) {
          const msg = output || err.message || "Bob failed";
          resolve({ ok: false, output, error: msg });
          return;
        }
        resolve({ ok: true, output, error: "" });
      });
    } catch (e) {
      resolve({ ok: false, output: "", error: `Bob spawn failed: ${e.message}` });
      return;
    }
    if (child && child.stdin) {
      if (stdin !== null) child.stdin.end(stdin);
      else child.stdin.end();
    }
  });
}

/** `bob spec` — the Bob-Pipe language reference the agent reads before writing a script. */
async function bobSpec(topic) {
  const args = topic ? ["spec", String(topic)] : ["spec"];
  const res = await _runBob(args, { timeoutMs: 30000 });
  return res.ok ? { success: true, spec: res.output } : { success: false, error: res.error };
}

/**
 * Evaluate a Bob-Pipe script and (optionally) write a model + a rendered cover.
 *
 * @param {object} o
 * @param {string} o.script        Bob-Pipe source (fed on stdin — no temp file, no quoting issues)
 * @param {string} [o.outFile]     model output path (.glb/.stl/.obj/.3mf)
 * @param {string} [o.renderPng]   rendered cover PNG path
 * @param {string} [o.size]        render size "WxH" (default 960x640)
 * @param {number} [o.timeoutMs]
 * @returns {Promise<{success:boolean, output?:string, error?:string}>}
 */
async function bobEval({ script, outFile, renderPng, size, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  if (!script || !String(script).trim()) return { success: false, error: "script is required." };
  const args = ["eval"];
  if (outFile) args.push("--out", outFile);
  if (renderPng) args.push("--render", renderPng, "--size", size || "960x640");
  args.push("-"); // read the script from stdin
  const res = await _runBob(args, { stdin: String(script), timeoutMs });
  if (!res.ok) return { success: false, error: res.error, output: res.output };
  return { success: true, output: res.output };
}

module.exports = { BOB_VERSION, bobBinaryPath, bobAvailable, bobSpec, bobEval };
