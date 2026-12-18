"use strict";
/**
 * AME C527 — REGISTRY + BACKUP/RESTORE IPC boot band (verbatim from src/main.js L689-726,
 * zone sha256[:16] f1958c250f9c0c29 @ pre-cut f3b1e5d80, main.js 36,063B).
 *
 * Contract (factory DI, C525 startup-ipc-band idiom):
 *  • createRegistryBackupBand(ctx) called ONCE at the exact former block position in main.js —
 *    sequence preserved 1:1: registry pre-warm (+YAR wiring) -> removeHandler("registry.getAllVisible")
 *    -> registry-proactive registrations -> backup/routine-agent registrations. Zero top-level
 *    requires (boot-smoke safe); the RegistryClient require (old main.js L73) moved INTO the band.
 *  • LIVE bindings: DATA_DIR / CONFIG_FILE / MEMORY_DIR are boot-time `let`s assigned by
 *    setupPaths() long after module load — destructuring would freeze undefined; the band reads
 *    them via ctx getters only (C426 contract).
 *  • SNAPSHOTS identical to original module-load semantics: mainWindow (null at wiring time),
 *    relayState / loadConfig / saveConfig / getPath (stable-by-wiring-time).
 *  • Returns { _yoyRegistry } — parity with the old top-level binding (no downstream reader in
 *    main.js; kept for safety).
 *  • Documented rewrites (semantics-preserving): 3 require rebases (./ipc->../ipc, ./runtime->../runtime), RegistryClient require moved in (stale "top of file" line-comment updated), CONFIG_FILE/MEMORY_DIR snapshot-shorthand -> live ctx getters, getDATA_DIR closure -> ctx.DATA_DIR. Normalized body sha256[:16] d7398d5b000f89af
 */
module.exports.createRegistryBackupBand = function createRegistryBackupBand(ctx) {
  const { ipcMain, relayState, mainWindow, loadConfig, saveConfig, getPath } = ctx;
  // ── RegistryClient IPC ────
  // Exposes the model registry to the renderer for live model picker overlay.
  // (Alex Martin 2026-03-27: wire RegistryClient into model picker)
  const { getRegistry } = require("../runtime/registry/RegistryClient"); // v1.5.211: Wave 16 (moved from old main.js L73 with the band)
  const _yoyRegistry = getRegistry();
  // Pre-warm: kick off the first load in background (local cache/fallback, no blocking)
  _yoyRegistry
    .getAll()
    .then(() => {
      // Wire registry to YAR adapters once loaded
      setImmediate(() => {
        if (relayState.chatroomRelay?.yar?.setRegistry) {
          relayState.chatroomRelay.yar.setRegistry(_yoyRegistry);
          console.log("[Registry] Wired to YAR adapters ✅");
        }
        // [Wave 1 Cleanup] Removed contextManager wiring — relay no longer has contextManager
      });
    })
    .catch((_e) => {
      try {
        console.warn("[registry] pre-warm load failed:", _e && _e.message);
      } catch (_ignored) { /* log-only */ }
    });

  // M1 fix: guard against duplicate handler registration on hot-reload/restart
  ipcMain.removeHandler("registry.getAllVisible");
  // ─── Registry + Proactive (extracted Wave 3) ────
  const { registerRegistryProactiveHandlers } = require("../ipc/registry-proactive-handlers");
  registerRegistryProactiveHandlers(ipcMain, { _yoyRegistry, loadConfig, saveConfig });

  // ─── Backup/Restore + Routine Agent (extracted Wave 3) ────
  const { registerBackupHandlers, _startAutoBackupScheduler } = require("../ipc/backup-handlers");
  registerBackupHandlers(ipcMain, {
    mainWindow,
    get CONFIG_FILE() {
      return ctx.CONFIG_FILE;
    },
    get MEMORY_DIR() {
      return ctx.MEMORY_DIR;
    },
    getDATA_DIR: () => ctx.DATA_DIR,
    DATA_DIR: undefined,
    getPath,
    loadConfig,
    saveConfig,
    routineAgent: require("../runtime/routine-agent").routineAgent,
  });
  return { _yoyRegistry };
};
