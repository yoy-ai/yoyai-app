/**
 * whisper-model-resolver — single source of truth for which bundled whisper
 * model to use. [SLOW-STT 2026-11-06]
 *
 * Policy (A/B-verified 2026-11-03 on a dev laptop, Cantonese clip):
 *   - ggml-medium-q5_0.bin  (514MB): identical transcript to f16, ~2x faster
 *     (3.4s vs 7.0s per 16s clip warm). Preferred whenever present.
 *   - ggml-medium.bin       (1.4GB): full-precision fallback when q5_0 absent.
 *   - {userData}/models/whisper/ggml-medium.bin: fresh-clone fallback (24Sep2026 rule).
 *
 * Every spawn site (ipc handler, speech-tools, creative-media, manager guard)
 * resolves through here so a future model swap is a one-file change.
 *
 * [HOST-SHARE 2026-11-29] OOM root fix (row infra:whisper-server-per-instance-oom):
 * each YOY instance resolved its OWN model copy (…/YOY/<instance>/models/…),
 * the manager's port hash then differed per instance, so every instance
 * spawned its own ~1.9GB whisper-server — two of those on a 16GB mini2 OOM-killed
 * five agents (KeepAlive=false, nothing restarted them). Resolution order now:
 *   1. HOST-SHARED copy at <hostRoot>/models/whisper/ (hostRoot = two levels
 *      above an instance modelsDir …/YOY/<instance>/models/whisper) — all
 *      instances on one host resolve the SAME absolute path → same port →
 *      one owner + N clients (the manager's existing sidecar reuse contract).
 *   2. Instance-local copy (previous behavior, unchanged back-compat).
 * Ops note: create the shared dir once per host (copy or symlink the model);
 * absent shared copy → behavior identical to before this change.
 */
"use strict";
const fs = require("fs");
const path = require("path");

/** True when modelsDir matches …/<root>/<instance>/models/whisper (any depth). */
function _hostSharedDir(modelsDir) {
  // …/<root>/<instance>/models/whisper  → shared candidate = <root>/models/whisper
  const m = /^(.*)[/\\][^/\\]+[/\\]models[/\\]whisper$/.exec(String(modelsDir || ""));
  if (!m) return null;
  return path.join(m[1], "models", "whisper");
}

function _firstExistingModel(dir) {
  if (!dir) return null;
  const q5 = path.join(dir, "ggml-medium-q5_0.bin");
  if (fs.existsSync(q5)) return q5;
  const f16 = path.join(dir, "ggml-medium.bin");
  if (fs.existsSync(f16)) return f16;
  return null;
}

/**
 * [COMPONENTS 2026-11-29] A model the user installed through Settings →
 * Components lives at <dataDir>/components/whisper-model/<version>/. dataDir is
 * two levels above <dataDir>/models/whisper, so it is derivable from modelsDir.
 * Returns the executable model inside the first version dir that has one.
 */
function _componentsModel(modelsDir) {
  const root = path.dirname(path.dirname(String(modelsDir || "")));
  const compRoot = path.join(root, "components", "whisper-model");
  let versions;
  try {
    versions = fs.readdirSync(compRoot, { withFileTypes: true });
  } catch (e) {
    // No components tree (fresh install, tests) is a normal absence, not an error.
    return null;
  }
  for (const v of versions) {
    if (!v.isDirectory()) continue;
    const hit = _firstExistingModel(path.join(compRoot, v.name));
    if (hit) return hit;
  }
  return null;
}

function resolveWhisperModel(modelsDir) {
  // 0) user-installed component (explicit opt-in) outranks bundled copies
  const comp = _componentsModel(modelsDir);
  if (comp) return comp;
  // 1) host-shared copy (one server per host — see header note)
  const shared = _firstExistingModel(_hostSharedDir(modelsDir));
  if (shared) return shared;
  // 2) instance-local copy (original behavior)
  const local = _firstExistingModel(modelsDir);
  if (local) return local;
  return path.join(modelsDir, "ggml-medium.bin");
}

/**
 * [row :298 2026-11-29] Where a MISSING model should be downloaded to: the
 * host-shared dir when the instance modelsDir has the YOY layout (one 1.5GB
 * file per host — the second instance then finds it; no re-download), else
 * the instance dir (back-compat). Existing-model resolution is unchanged —
 * this only steers the download target of a first-run fetch.
 */
function resolveWhisperDownloadDir(modelsDir) {
  const shared = _hostSharedDir(modelsDir);
  // [row :298 follow-up 2026-11-29] Host-share promotion is an HQ-ONLY concept:
  // YOY_DATA_ROOT / YOY_DATA_DIR are set exclusively by HQ start scripts
  // (src/runtime/sdk/dci-index.js:429 documents the signal). A PACKAGED
  // single-user install has no sibling instances, and its modelsDir
  // (.../Application Support/YOY AI/models/whisper) satisfies the generic
  // <a>/<b>/models/whisper layout — promoting there would strip the app
  // container name and steer a 1.4GB download into a stray
  // .../Application Support/models/whisper that uninstall never cleans.
  if (shared && (process.env.YOY_DATA_ROOT || process.env.YOY_DATA_DIR)) return shared;
  return modelsDir;
}

module.exports = { resolveWhisperModel, resolveWhisperDownloadDir };
