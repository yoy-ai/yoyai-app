/**
 * Pack-aware path resolution — single source of truth for all
 * native/spawned resource paths (Python workers, TTS models).
 *
 * Problem this solves: Python child processes CANNOT read inside app.asar.
 * Any path derived from __dirname breaks in packaged builds. All spawn
 * sites for .py workers / model dirs MUST route through this module.
 *
 * Layout mapping:
 *   dev      → <repo>/src/voice, <repo>/resources/*
 *   packaged → <Resources>/voice, <Resources>/kokoro, <Resources>/piper
 *              (shipped via package.json build.extraResources)
 */

const path = require("path");
const fs = require("fs");

let _electronApp = null;
function _app() {
  if (_electronApp !== null) return _electronApp;
  try {
    _electronApp = require("electron").app || null;
  } catch (_) {
    _electronApp = false; // non-Electron context (tests/CLI)
  }
  return _electronApp;
}

/** true when running from a packaged (installed) build */
function isPackaged() {
  const app = _app();
  try {
    return !!(app && app.isPackaged);
  } catch (_) {
    return false;
  }
}

/** Directory containing the bundled kokoro-worker.py (+ requirements.txt) */
function voiceDir() {
  if (isPackaged()) return path.join(process.resourcesPath, "voice");
  return path.join(__dirname, "..", "voice"); // src/voice
}

/** Full path of the Python voice worker script */
function voiceWorkerPath() {
  return path.join(voiceDir(), "kokoro-worker.py");
}

/**
 * Kokoro ONNX model dir.
 * Prefers bundled models when present; falls back to runtime-downloaded
 * models in userData (models download on first use).
 */
function kokoroModelDir(userModelDir) {
  const bundled = isPackaged()
    ? path.join(process.resourcesPath, "kokoro")
    : path.join(__dirname, "..", "..", "resources", "kokoro");
  if (fs.existsSync(path.join(bundled, "voices-v1.0.bin"))) return bundled;
  return userModelDir;
}

/** Piper voice models dir (may not exist until models are bundled) */
function piperVoicesDir() {
  if (isPackaged()) return path.join(process.resourcesPath, "piper", "voices");
  return path.join(__dirname, "..", "..", "resources", "piper", "voices");
}

/** Whisper models dir */
function whisperDir() {
  if (isPackaged()) return path.join(process.resourcesPath, "whisper");
  return path.join(__dirname, "..", "..", "resources", "whisper");
}

/**
 * Safe cwd for spawned workers:
 * dev → repo root (so venv/relative refs work); packaged → userData (writable).
 */
function workerCwd(userDataDir) {
  if (isPackaged()) {
    const app = _app();
    try {
      return userDataDir || app.getPath("userData");
    } catch (_) {
      return userDataDir || process.cwd();
    }
  }
  return path.join(__dirname, "..", ".."); // repo root
}

module.exports = {
  isPackaged,
  voiceWorkerPath,
  kokoroModelDir,
  piperVoicesDir,
  whisperDir,
  workerCwd,
};
