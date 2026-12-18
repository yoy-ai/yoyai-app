/**
 * Registry & Proactive AI IPC Handlers
 * Extracted from main.js — Wave 3 monolith refactor
 */
function registerRegistryProactiveHandlers(ipcMain, deps) {
  const { _yoyRegistry, loadConfig, saveConfig } = deps;

  // Single owner for the IPC fail envelope — handler catches share one shape;
  // user-facing bytes stay identical (pure substitution, lane d).
  const _ipcFail = (e) => ({ success: false, error: e.message });

  // ── Registry handlers ─────────────────────────────────────────────────────
  ipcMain.handle("registry.getAllVisible", async () => {
    try {
      return await _yoyRegistry.getVisible();
    } catch (e) {
      console.warn("[Registry IPC] getAllVisible error:", e.message);
      return [];
    }
  });

  ipcMain.handle("registry.getModelsByProvider", async (event, provider) => {
    try {
      const all = await _yoyRegistry.getVisible();
      if (!provider) return all;
      return all.filter((m) => {
        const idPrefix = (m.id || "").split("/")[0];
        return idPrefix === provider || (m.provider || "") === provider;
      });
    } catch (e) {
      console.warn("[Registry IPC] getModelsByProvider error:", e.message);
      return [];
    }
  });

  // [2026-12-06] Force a registry refresh. The weekly cache lives 7 days by design (staggered fetch), so a merged
  // registry update otherwise reaches a running agent only on its next restart or cache expiry. This lets HQ
  // (or the UI, later) pull the new version without a restart. Returns the version it landed on.
  ipcMain.handle("registry.refresh", async () => {
    try {
      const data = await _yoyRegistry.refresh();
      return { success: true, version: (data && data.version) || null, models: (data && data.models && data.models.length) || 0 };
    } catch (e) {
      console.warn("[Registry IPC] refresh error:", e.message);
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle("registry.getAuthUrl", async (event, providerId) => {
    try {
      const { getAuthUrl } = require("../ai/registry-loader");
      const url = getAuthUrl(providerId);
      return { success: true, url };
    } catch (e) {
      console.warn("[Registry IPC] getAuthUrl error:", e.message);
      return { success: false, url: null };
    }
  });

  // ── Proactive AI handlers ─────────────────────────────────────────────────
  const { routineAgent } = require("../runtime/routine-agent");

  ipcMain.handle("proactive-config", async (event, args) => {
    const config = loadConfig();
    try {
      if (args.action === "get") {
        return { success: true, config: config.proactive || {} };
      }
      if (args.action === "save") {
        config.proactive = { ...config.proactive, ...args.config };
        saveConfig(config);
        try {
          routineAgent.setConfig(config);
        } catch (e) {
          // non-fatal: config is already persisted; the agent re-reads it on next start
          console.warn("[Proactive] ⚠️ routineAgent.setConfig failed after save (non-fatal):", e?.message || e);
        }
        return { success: true };
      }
      if (args.action === "toggle") {
        if (!config.proactive) config.proactive = {};
        config.proactive.enabled = !!args.enabled;
        saveConfig(config);
        try {
          routineAgent.setConfig(config);
        } catch (e) {
          // non-fatal: config is already persisted; the agent re-reads it on next start
          console.warn("[Proactive] ⚠️ routineAgent.setConfig failed after toggle (non-fatal):", e?.message || e);
        }
        return { success: true, enabled: config.proactive.enabled };
      }
      return { success: false, error: "Unknown action" };
    } catch (e) {
      console.error("[Proactive] Config error:", e.message);
      return _ipcFail(e);
    }
  });

  ipcMain.handle("proactive-monitors", async (event, args) => {
    try {
      if (args.action === "list") {
        return { success: true, monitors: [] };
      }
      return { success: false, error: "Smart Monitors removed — use scheduled tasks via chatroom instead." };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  ipcMain.handle("proactive-morning-briefing", async () => {
    try {
      const result = await routineAgent.triggerMorningBriefing();
      return { success: true, ...result };
    } catch (e) {
      console.error("[Proactive] Morning briefing trigger error:", e.message);
      return _ipcFail(e);
    }
  });

  ipcMain.handle("proactive-status", async () => {
    try {
      const config = loadConfig();
      return {
        success: true,
        enabled: !!(config.proactive?.enabled),
        morningBriefing: !!(config.proactive?.morningBriefing),
        taskCount: (config.proactive?.tasks?.length) || 0,
      };
    } catch (e) {
      return _ipcFail(e);
    }
  });
}

module.exports = { registerRegistryProactiveHandlers };
