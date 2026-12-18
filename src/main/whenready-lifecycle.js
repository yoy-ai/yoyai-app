/**
 * whenReady LIFECYCLE PIN + SILENT TOOL INSTALL — extracted from src/main.js
 * (AME C187, HugoDay). Body VERBATIM from main.js Zone B @ e3a4e4e3 (2026-10-22,
 * content-anchored 'Lifecycle: read config' .. '}, 8000);'). Statement order
 * unchanged. DI per whenready-init-core C171 idiom — ctx: { loadConfig } single
 * key (function declaration, stable binding, direct pass). Lazy require paths
 * adjusted ./ -> ../ (this module lives one level deeper than main.js).
 */
const logger = require("../runtime/logger.js");
'use strict';

module.exports = function createWhenreadyLifecycle(ctx) {
  // [win-sync w1148] + saveConfig: silentInstall persists installerComplete once, not every boot
  const { loadConfig, saveConfig } = ctx;
  return function initWhenreadyLifecycle() {
  // Lifecycle: read config and pin any local AI runtime set as default provider
  // This ensures always-on + watchdog for user's chosen local AI (Ollama, LM Studio etc.)
  try {
    const lifecycle = require("../runtime/lifecycle");
    lifecycle.updateFromConfig(loadConfig());
    logger.debug("[Lifecycle] Startup pins applied");
  } catch (e) {
    console.warn("[Lifecycle] Startup init failed:", e.message);
  }

  // ── Silent background tool install (FFmpeg + Mermaid) ────
  // Runs after the window is fully loaded — zero startup delay for the user.
  // No UI, no overlay, no scary terminal output. Logged to console only.
  setTimeout(() => {
    try {
      // [win-sync w1132a] Freeze telemetry: sample main-thread event-loop lag. A spike (>1.5s) becomes ONE
      // structured [freeze] line in main.log (duration + rss/heap + which handles were alive); the ring is
      // readable via global.__YOY_LAG_WATCH.snapshot(). Never fatal: startLagWatch returns null on failure.
      try {
        const { startLagWatch } = require("../runtime/util/event-loop-lag-watch");
        const lag = startLagWatch({ logger });
        if (lag) global.__YOY_LAG_WATCH = lag;
      } catch (e) {
        console.warn("[Freeze] lag watch init failed:", e.message);
      }

      const { silentInstall } = require("../installer/tier1");
      const cfg = loadConfig();
      silentInstall(cfg, undefined, saveConfig).catch((e) => console.warn("[Installer] Silent install error:", e.message));
    } catch (e) {
      console.warn("[Installer] Could not load installer:", e.message);
    }
  }, 8000); // 8s delay — let the app fully settle first
  };
};
