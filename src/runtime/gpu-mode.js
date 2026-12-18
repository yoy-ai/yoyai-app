"use strict";
/**
 * gpu-mode.js — Hardware acceleration mode with crash-recovery fallback.
 *
 * History: main.js previously called app.disableHardwareAcceleration()
 * unconditionally to avoid a macOS-ARM GPU crash → white-screen loop. The
 * cost was permanent SwiftShader (CPU) software rendering, which kept the
 * GPU helper at ~21% CPU and made the whole UI sluggish.
 *
 * This module keeps the safety net while restoring hardware acceleration:
 *   - Default: hardware acceleration ENABLED.
 *   - If the GPU process crashes repeatedly, persist a fallback flag so the
 *     NEXT launch silently drops to software rendering (current behaviour).
 *   - Env overrides: YOY_DISABLE_GPU=1 (force off), YOY_ENABLE_GPU=1 (force on).
 *
 * The decision logic is pure/testable; file I/O is best-effort and never throws.
 */

const fs = require("fs");
const path = require("path");
const { writeFileAtomicSync } = require("./util/atomic-write");

const MODE_FILE = "gpu-mode.json";
const CRASH_THRESHOLD = 3;
const CRASH_WINDOW_MS = 10 * 60 * 1000; // 10 minutes

function _modePath(userDataDir) {
  return path.join(userDataDir, MODE_FILE);
}

function _read(userDataDir) {
  try {
    const raw = fs.readFileSync(_modePath(userDataDir), "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (_) {
    return {};
  }
}

function _write(userDataDir, data) {
  try {
    fs.mkdirSync(userDataDir, { recursive: true });
    writeFileAtomicSync(_modePath(userDataDir), JSON.stringify(data, null, 2)); /* atomic [ame port 2026-11-01] */
    return true;
  } catch (_) {
    return false;
  }
}

function _envOn(env, key) {
  return String((env && env[key]) || "").trim() === "1";
}

/**
 * Decide whether to disable hardware acceleration.
 * Priority: explicit env override > persisted crash-fallback > default (enabled).
 * @returns {boolean} true = disable (software rendering), false = use hardware.
 */
function shouldDisableHardwareAcceleration(userDataDir, env) {
  if (_envOn(env, "YOY_DISABLE_GPU")) return true;
  if (_envOn(env, "YOY_ENABLE_GPU")) return false;
  const state = _read(userDataDir);
  return state.disabled === true;
}

/**
 * Record a GPU process crash. After CRASH_THRESHOLD crashes within
 * CRASH_WINDOW_MS, persist disabled=true so the next launch falls back to
 * software rendering. Never throws.
 * @returns {{count:number, persistedDisable:boolean}}
 */
function noteGpuCrash(userDataDir, now) {
  const t = typeof now === "number" ? now : Date.now();
  const state = _read(userDataDir);
  let crashes = Array.isArray(state.crashes) ? state.crashes : [];
  crashes = crashes.filter((x) => typeof x === "number" && t - x < CRASH_WINDOW_MS);
  crashes.push(t);
  const persistedDisable = crashes.length >= CRASH_THRESHOLD;
  const disabled = persistedDisable || state.disabled === true;
  _write(userDataDir, { disabled, crashes });
  return { count: crashes.length, persistedDisable };
}

/** Reset the persisted state (tests / manual recovery). */
function reset(userDataDir) {
  return _write(userDataDir, { disabled: false, crashes: [] });
}

module.exports = {
  shouldDisableHardwareAcceleration,
  noteGpuCrash,
  reset,
  MODE_FILE,


};
