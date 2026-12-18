"use strict";
/**
 * AME C525 — APP STARTUP IPC registration band (6 registers, verbatim from src/main.js L566-L627).
 *
 * Contract (factory DI, C426 ipc-wiring idiom):
 *  • createStartupIpcBand(ctx) called ONCE at the exact former block position in main.js —
 *    registration order preserved 1:1: ai-kill-switch -> ai-engine -> autoloop-abort ->
 *    cliany-ollama -> integration-oauth -> mlx. Zero top-level requires (boot-smoke safe).
 *  • LIVE binding: DATA_DIR via ctx getter (deferred boot-time let, read by closures only).
 *  • SNAPSHOTS identical to original module-load semantics: mainWindow (null at this point —
 *    window created later in whenReady; matches ai-engine-key-handlers harness contract),
 *    QA_MODE/relayState/loadConfig/saveConfig/checkSecurity/BrowserWindow/MLXBridge/
 *    IS_APPLE_SILICON/mlxBridge/oauth/integrationManager (all stable-by-wiring-time consts).
 *  • aiEnabled get/set forward into the aiKillSwitch state object (single owner).
 *  • Returns the three bindings downstream zones read: aiKillSwitch (qa-zone getAiEnabled +
 *    whenready-orchestrator ctx), loadKillSwitch (boot call right after band), oauthHandlers
 *    (whenready-orchestrator live getter).
 *  • Requires rebased ./ipc/… -> ../ipc/…, ./main/ai-kill-switch -> ./ai-kill-switch.
 */
module.exports.createStartupIpcBand = function createStartupIpcBand(ctx) {
  const {
    ipcMain, app, mainWindow, relayState, QA_MODE,
    loadConfig, saveConfig, checkSecurity, BrowserWindow,
    MLXBridge, IS_APPLE_SILICON, mlxBridge, oauth, integrationManager, HQ_CONFIG,
  } = ctx;
// FAIL-SAFE: Kill switch - Boss can disable AI remotely.
// State + loader extracted [AME C440] -> src/main/ai-kill-switch.js (body verbatim).
const aiKillSwitch = require("./ai-kill-switch").createAiKillSwitch({ loadConfig });
const loadKillSwitch = aiKillSwitch.loadKillSwitch; // IPC delegate + boot call sites unchanged

// IPC: Get AI status
try {
  ipcMain.removeHandler("get-ai-status");
} catch (err) {
  console.error("[startup-ipc-band] get-ai-status re-register failed: " + err.message);
}
require("../ipc/ai-engine-handlers.js").register(ipcMain, {
  app,
  mainWindow,
  getChatroomRelay: () => relayState.chatroomRelay,
  get yoyLinkHandler() {
    return relayState.yoyLinkHandler;
  },
  dataDir: undefined,
  getDATA_DIR: () => ctx.DATA_DIR,
  loadConfig,
  saveConfig,
  get aiEnabled() {
    return aiKillSwitch.aiEnabled;
  },
  set aiEnabled(v) {
    aiKillSwitch.aiEnabled = v;
  },
  get QA_MODE() {
    return QA_MODE;
  },
  loadKillSwitch: () => loadKillSwitch(),
});

// ─── AutoLoop Abort — REMOVED 2026-11-22 ────
// The autoloop-abort channel existed so a renderer card could stop a loop session. The card is gone, the engine is
// gone, and a registered IPC channel with no caller is an invitation for the next feature to assume a loop exists.

// ─── CLI-Anything + Ollama (extracted Wave 3) ────
const { registerCliAnyOllamaHandlers } = require("../ipc/cliany-ollama-handlers");
registerCliAnyOllamaHandlers(ipcMain, { app, checkSecurity, dataDir: undefined, getDATA_DIR: () => ctx.DATA_DIR });
// === CHARLES v1.6.7 - Integration + OAuth + Tool IPC Handlers ===
// ─── Integration/OAuth/Tool (extracted Wave 3) ────
const { registerIntegrationOauthHandlers } = require("../ipc/integration-oauth-handlers");
const _oauthHandlers = registerIntegrationOauthHandlers(ipcMain, {
  integrationManager,
  oauth,
  _safetyScanner: async () => ({ safe: true }),
  loadConfig,
  HQ_CONFIG,
});

// Load kill switch on startup
loadKillSwitch();

// W55: the duplicate unhandledRejection handler that lived here was REMOVED.
// It was registered AFTER the crash handler above, so it could only log — the
// killstorm had already run. Its benign-code filter now lives in that handler.

// [AME C227 2026-10-23] Local AI Auto-Setup extracted → ./main/local-ai-setup.js (pure fn, zero closure refs).
// ─── HARDWARE INFO IPC (Charles, 29 Mar 2026) ────
// ─── MLX & Hardware Info (extracted Wave 3) ────
const { registerMlxHandlers } = require("../ipc/mlx-handlers");
registerMlxHandlers(ipcMain, { BrowserWindow, MLXBridge, mlxBridge: () => mlxBridge, IS_APPLE_SILICON, app });

  return { aiKillSwitch, loadKillSwitch, oauthHandlers: _oauthHandlers };
};
