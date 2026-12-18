"use strict";
/**
 * electron-config-boot.js — [AME C532 2026-11-02] Electron boot config band, carved
 * VERBATIM out of src/main.js L168-186 @ 5bc8eb696 (zone sha 11b11909dac74834;
 * pre-cut main.js 35,422B / 35,000 chars / 748L) — factory-DI idiom (C224/C424/C426/C530).
 *
 * ctx IN : app (Electron app), path (node path), config (HQ_CONFIG — nullable, the
 *          original inline code already assumed optional chaining).
 * ctx OUT: none — pure boot side effects (app.commandLine switches + one
 *          hardware-acceleration decision). ZERO host-state reads/writes.
 *
 * Documented rewrites (2 — the ONLY non-verbatim edits):
 *   1. HQ_CONFIG -> config                              (ctx destructure at call site)
 *   2. require("./runtime/gpu-mode") -> ../runtime      (C160 require rebase)
 */

// [C909 2026-11-11] Reverted #1763 p35 sweep (9454c5e13) here: its top-level logger import
// broke C532 inert-at-load (G1); logger.debug hid this boot line in prod. Band verbatim again.

function applyElectronConfig({ app, path, config }) {
// ═══ ELECTRON CONFIG — minimal for stability ═══
// Removed disableHardwareAcceleration / disable-gpu / no-sandbox (caused crashes); per-instance
// disk cache dir fixes the GPU cache error that blocks file loading + Chromium cache-lock
// conflicts when multiple YOY instances (Brian, David, Eric) run simultaneously.
const _cacheInstanceName = (config?.instanceLock || config?.appName || "default").replace(/[^a-zA-Z0-9-]/g, "-");
app.commandLine.appendSwitch("disk-cache-dir", path.join(require("os").tmpdir(), `YOY-cache-${_cacheInstanceName}`));
app.commandLine.appendSwitch("disable-gpu-shader-disk-cache");
// macOS ARM: GPU process gets SIGKILL on this hardware (exit_code=9).
// Crash triggers renderer reload → "Render frame disposed" → white screen loop.
// Solution (revised R01): keep the SAFETY NET but restore hardware acceleration.
// Default = hardware ON; if the GPU process crashes repeatedly, fall back to
// software rendering on the next launch (persisted). See runtime/gpu-mode.js.
const _gpuMode = require("../runtime/gpu-mode");
if (_gpuMode.shouldDisableHardwareAcceleration(app.getPath("userData"), process.env)) {
  console.log("[MAIN] 🔻 Hardware acceleration DISABLED (software fallback)");
  app.disableHardwareAcceleration();
} else {
  console.log("[MAIN] ⚡ Hardware acceleration ENABLED");
}
}

module.exports = { applyElectronConfig };
