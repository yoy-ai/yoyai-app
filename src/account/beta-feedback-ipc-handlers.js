const logger = require("../runtime/logger.js");
/**
 * YOY Beta Feedback IPC Handlers
 * Registers IPC handlers for beta feedback operations in Electron main process
 * Renderer → IPC → main process → BetaFeedback module
 */

const { ipcMain } = require("electron");
const { exportLocalDiagnostics } = require("./local-diagnostics");

// ── Single owner for the 9 IPC failure envelopes below (was 9 verbatim copies).
// `e.message` alone answered `error: undefined` for a non-Error throw (a string or
// rejection reason), losing the failure text entirely. Coerced + bounded here.
const _failMsg = (e) => String((e && e.message) || e).slice(0, 200);
const _fail = (e) => ({ success: false, error: _failMsg(e) });

function registerBetaFeedbackHandlers(betaFeedback) {
  if (!betaFeedback) {
    logger.debug("[BetaFeedback:IPC] No beta feedback instance, skipping IPC registration");
    return;
  }

  // Submit a report (from renderer overlay or chat)
  ipcMain.handle("beta:submit", async (event, params) => {
    try {
      const result = await betaFeedback.submitReport(params);
      return result;
    } catch (e) { return _fail(e); }
  });

  // Legacy compat — also register the old channel name
  ipcMain.handle("beta-submit-report", async (event, params) => {
    try {
      const result = await betaFeedback.submitReport(params);
      return result;
    } catch (e) { return _fail(e); }
  });

  // Get current user's feedback stats
  ipcMain.handle("beta:stats", async () => {
    try {
      return await betaFeedback.getUserStats();
    } catch (e) { return _fail(e); }
  });

  ipcMain.handle("beta-get-stats", async () => {
    try {
      return await betaFeedback.getUserStats();
    } catch (e) { return _fail(e); }
  });

  // Force sync pending reports
  ipcMain.handle("beta-sync", async () => {
    try {
      await betaFeedback.syncQueue();
      return { success: true };
    } catch (e) { return _fail(e); }
  });

  // Check if user is eligible to submit (auth + rate limit)
  ipcMain.handle("beta-can-submit", async () => {
    try {
      const auth = betaFeedback._requireAuth();
      if (!auth.ok) return { canSubmit: false, reason: auth.error };
      const rateLimit = betaFeedback._checkRateLimit();
      if (!rateLimit.ok) return { canSubmit: false, reason: rateLimit.error };
      return { canSubmit: true, remaining: rateLimit.remaining };
    } catch (e) { return { canSubmit: false, reason: _failMsg(e) }; }
  });

  logger.debug("[BetaFeedback:IPC] Handlers registered ✅");
}

function registerHQTriageHandlers() {
  // Generate daily HQ report
  ipcMain.handle("hq:daily-report", async () => {
    try {
      const hqTriage = global.hqTriage;
      if (!hqTriage) return { success: false, error: "HQ Triage not initialized" };
      const report = await hqTriage.generateDailyReport();
      return { success: true, report };
    } catch (e) { return _fail(e); }
  });

  // Trigger manual triage poll
  ipcMain.handle("hq:trigger-poll", async () => {
    try {
      const hqTriage = global.hqTriage;
      if (!hqTriage) return { success: false, error: "HQ Triage not initialized" };
      await hqTriage._poll();
      return { success: true };
    } catch (e) { return _fail(e); }
  });

  logger.debug("[BetaFeedback:IPC] HQ Triage handlers registered ✅");
}

// R27: Local diagnostics export — opt-in, local-only, nothing auto-uploads
function registerDiagnosticsHandlers(dataDir) {
  ipcMain.handle("diagnostics:export-local", async (event, params) => {
    try {
      return exportLocalDiagnostics({ dataDir, trigger: params?.trigger || "manual", extraNotes: params?.notes });
    } catch (e) { return _fail(e); }
  });
}

module.exports = { registerBetaFeedbackHandlers, registerHQTriageHandlers, registerDiagnosticsHandlers };
