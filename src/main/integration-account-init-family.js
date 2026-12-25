/**
 * AME Cycle 531 (2026-11-02): integration + account init family.
 *
 * initIntegrations() (main.js L159-173 @ a3cd55efa) + the account-system impl
 * require (L179) + the async initAccountSystem() wrapper (L184-197) carved out.
 * The live lets integrationManager / betaFeedback / feedbackRouter STAY in
 * main.js as the single source of truth (crash-zone readers + getters); this
 * family writes them back through injected setters (C528 documented-rewrite
 * idiom). Bare identifiers from main.js scope are resolved via ctx closure
 * (C424/C426 factory idiom) — bind() alone does NOT resolve identifiers.
 *
 * Documented rewrites (5, all inside the two arms):
 *   initIntegrations: `integrationManager = new IntegrationManager({dataDir: DATA_DIR, ...})`
 *     -> `const integrationManager = new IntegrationManager({ dataDir: getDATA_DIR(), ...})`
 *     + `setIntegrationManager(integrationManager)` added before return
 *   initAccountSystem: `DATA_DIR,` -> `DATA_DIR: getDATA_DIR(),`
 *     `betaFeedback = accountSystemState.betaFeedback;` -> `setBetaFeedback(...)`
 *     `feedbackRouter = accountSystemState.feedbackRouter;` -> `setFeedbackRouter(...)`
 *   Everything else verbatim (loadConfig/app/ipcMain/getToolExecutor/getMainWindow
 *   pass through unchanged — getters were already getter-form in the original).
 *
 * ctx contract (in): app, ipcMain, loadConfig (stable fn), getDATA_DIR/getToolExecutor/
 *   getMainWindow (live getters — DATA_DIR/toolExecutor/mainWindow are declared AFTER
 *   wiring time in main.js; C227/C231 TDZ idiom), setIntegrationManager/setBetaFeedback/
 *   setFeedbackRouter (live-let writeback to main.js single sources of truth).
 * ctx contract (out): { initIntegrations, initAccountSystem } — closures, invoked at
 *   boot by the whenReady orchestrator.
 *
 * Zero side effects until factory invoked. Account impl require is inert
 * (ipc registration only happens when initAccountSystem(host) is called).
 */
"use strict";

const { initAccountSystem: _initAccountSystemImpl, accountSystemState } = require("../ipc/account-system");

function createIntegrationAccountInitFamily(ctx) {
  const {
    app,
    ipcMain,
    loadConfig,
    getDATA_DIR,
    getToolExecutor,
    getMainWindow,
    setIntegrationManager,
    setBetaFeedback,
    setFeedbackRouter,
  } = ctx;

  function initIntegrations() {
    try {
      const IntegrationManager = require("../integrations/manager");
      const integrationManager = new IntegrationManager({
        dataDir: getDATA_DIR(),
        loadConfig,
      });
      integrationManager.loadConfigured();
      global.integrationManager = integrationManager;
      setIntegrationManager(integrationManager);
      // Periodic background mirror refresh for Calendar/Drive — an LLM-free
      // timer (no model turn, no token cost). Non-fatal: a failure here must
      // never stop integration init.
      try {
        require("../calendar/calendar-sync-background").startCalendarSyncBackground({
          manager: integrationManager,
        });
      } catch (e) {
        console.debug("[MAIN] calendar bg sync init skipped:", e && e.message);
      }
      return integrationManager;
    } catch (e) {
      console.error("[MAIN] Integration manager init error:", e.message);
      return null;
    }
  }

  async function initAccountSystem() {
    const session = await _initAccountSystemImpl({
      app,
      ipcMain,
      DATA_DIR: getDATA_DIR(),
      loadConfig,
      getToolExecutor,
      getMainWindow,
    });
    setBetaFeedback(accountSystemState.betaFeedback);
    setFeedbackRouter(accountSystemState.feedbackRouter);
    return session;
  }

  return { initIntegrations, initAccountSystem };
}

module.exports = { createIntegrationAccountInitFamily };
