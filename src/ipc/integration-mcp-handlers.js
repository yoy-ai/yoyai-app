/**
 * Integration + MCP + Security Settings IPC Handlers
 * Extracted from src/main.js
 * Dependencies: integrationManager, loadConfig, saveConfig, mcpManager, toolExecutor
 */

const logger = require("../runtime/logger.js");
const _failMsg = (e) => String((e && e.message) || e).slice(0, 200);
const _fail = (e) => ({ success: false, error: _failMsg(e) });
// Single owner (debt beat 1758): 7 MCP handlers bail with this same envelope.
// A factory, not a shared const, so each call still returns a fresh object.
const _noMcp = () => ({ success: false, error: "MCP not initialized" });
// [usr 2026-12-22] ONE owner for "a connector / MCP / skill change happened" —
// drops the user-situation cache so the next prompt turn is not 60s-stale.
const _usrInvalidate = () => require("../runtime/sdk/user-situation-registry").invalidateSafe();

// SECURITY STATUS — one owner for the security-status channel.
function _registerSecurityStatusHandlers(ipcMain) {
  // ============================================
  // SECURITY STATUS
  // ============================================
  ipcMain.handle("get-security-status", () => {
    return {
      encryption: true,
      localStorage: true,
      apiKeysProtected: true,
    };
  });
}

// INTEGRATION IPC HANDLERS — one owner for the 10 integration channels.
function _registerIntegrationHandlers(ipcMain, { getIntegrationManager, loadConfig, saveConfig }) {
  // ============================================
  // INTEGRATION IPC HANDLERS
  // ============================================
  ipcMain.handle("integration-list", () => {
    const integrationManager = getIntegrationManager();
    if (!integrationManager) return [];
    return integrationManager.getAllInfo();
  });

  ipcMain.handle("get-integrations", async () => {
    try {
      const integrationManager = getIntegrationManager();
      if (!integrationManager) return [];
      return typeof integrationManager.getAll === "function" ? integrationManager.getAll() : [];
    } catch (e) {
      return [];
    }
  });

  ipcMain.handle("integration-setup", async (event, { id, credentials }) => {
    const integrationManager = getIntegrationManager();
    if (!integrationManager) return { success: false, error: "Integration manager not initialized" };
    return await integrationManager.setupIntegration(id, credentials);
  });

  ipcMain.handle("integration-test", async (event, id) => {
    const integrationManager = getIntegrationManager();
    if (!integrationManager) return { success: false, error: "Integration manager not initialized" };
    return await integrationManager.testIntegration(id);
  });

  // [usr 2026-12-22] _usrInvalidate now lives at module scope (one owner, also
  // used by the MCP toggle/add/remove handlers below).

  ipcMain.handle("integration-disconnect", (event, id) => {
    const integrationManager = getIntegrationManager();
    if (!integrationManager) return { success: false, error: "Integration manager not initialized" };
    const res = integrationManager.disconnectIntegration(id);
    if (!res || res.success !== false) _usrInvalidate();
    return res;
  });

  ipcMain.handle("integration-save-state", (event, { id, state }) => {
    try {
      const cfg = loadConfig();
      if (!cfg.connectState) cfg.connectState = {};
      cfg.connectState[id] = state;
      saveConfig(cfg);
      return { success: true };
    } catch (e) {
      return _fail(e);
    }
  });

  ipcMain.handle("integration-connect", async (event, type, credentials) => {
    const integrationManager = getIntegrationManager();
    if (!integrationManager) return { success: false, error: "Integration manager not initialized" };
    if (type !== "imap") return { success: false, error: "Only IMAP supported" };
    const res = await integrationManager.setupIntegration("imap", credentials);
    if (!res || res.success !== false) _usrInvalidate();
    return res;
  });

  ipcMain.handle("integration-tools", () => {
    const integrationManager = getIntegrationManager();
    if (!integrationManager) return [];
    return integrationManager.getAllTools();
  });

  ipcMain.handle("integration-health-status", () => {
    try {
      const { getIntegrationHealthStatus } = require("../integrations/health-drift");
      return getIntegrationHealthStatus();
    } catch (_) {
      return {};
    }
  });
}

// MCP server lifecycle — one owner for list/add/remove/start/stop/restart/tools/all-tools.
function _registerMcpServerLifecycle(ipcMain, getMcpManager, _allTools) {
  // ============================================
  // MCP — Model Context Protocol IPC Handlers
  // ============================================
  ipcMain.handle("mcp-list-servers", async () => {
    const mcpManager = getMcpManager();
    if (!mcpManager) return [];
    return mcpManager.getAllServers();
  });

  ipcMain.handle("mcp-add-server", async (event, config) => {
    const mcpManager = getMcpManager();
    if (!mcpManager) return _noMcp();
    try {
      const serverId = config.id || config.name;
      if (!serverId) return { success: false, error: "Server config missing id/name" };
      const result = await mcpManager.addServer(serverId, config);
      _usrInvalidate();
      return { success: true, ...result };
    } catch (e) {
      return _fail(e);
    }
  });

  ipcMain.handle("mcp-remove-server", async (event, id) => {
    const mcpManager = getMcpManager();
    if (!mcpManager) return _noMcp();
    try {
      await mcpManager.removeServer(id);
      _usrInvalidate();
      return { success: true };
    } catch (e) {
      return _fail(e);
    }
  });

  ipcMain.handle("mcp-start-server", async (event, id) => {
    const mcpManager = getMcpManager();
    if (!mcpManager) return _noMcp();
    try {
      const result = await mcpManager.startServer(id);
      return { success: true, status: mcpManager.getServerStatus(id) };
    } catch (e) {
      return _fail(e);
    }
  });

  ipcMain.handle("mcp-stop-server", async (event, id) => {
    const mcpManager = getMcpManager();
    if (!mcpManager) return _noMcp();
    try {
      await mcpManager.stopServer(id);
      return { success: true };
    } catch (e) {
      return _fail(e);
    }
  });

  ipcMain.handle("mcp-restart-server", async (event, id) => {
    const mcpManager = getMcpManager();
    if (!mcpManager) return _noMcp();
    try {
      await mcpManager.restartServer(id);
      return { success: true, status: mcpManager.getServerStatus(id) };
    } catch (e) {
      return _fail(e);
    }
  });

  ipcMain.handle("mcp-server-tools", async (event, id) => {
    const mcpManager = getMcpManager();
    if (!mcpManager) return [];
    const status = mcpManager.getServerStatus(id);
    return status?.tools || [];
  });

  ipcMain.handle("mcp-all-tools", _allTools);
}

// MCP catalog + status — one owner for toggle/test/get-tools/catalog/status.
function _registerMcpCatalogAndStatusHandlers(ipcMain, getMcpManager, _allTools) {
  ipcMain.handle("mcp-toggle-server", async (event, name) => {
    const mcpManager = getMcpManager();
    if (!mcpManager) return _noMcp();
    try {
      const status = mcpManager.getServerStatus(name);
      // Real manager statuses are lazy | starting | connected | stopped | error.
      // The old check (=== "running") never matched, so a connected server was
      // always sent to startServer() (a no-op) and could never be stopped.
      // 2026-12-19 audit: mcp-toggle-server flips start/stop only — use
      // mcp-set-enabled for the persisted on/off switch.
      if (status && (status.status === "connected" || status.status === "running")) {
        await mcpManager.stopServer(name);
        _usrInvalidate();
        return { success: true, status: "stopped" };
      } else {
        await mcpManager.startServer(name);
        _usrInvalidate();
        return { success: true, status: "connected" };
      }
    } catch (e) {
      return _fail(e);
    }
  });

  // Persisted on/off — writes config.enabled (survives restart) then starts/stops.
  ipcMain.handle("mcp-set-enabled", async (event, name, enabled) => {
    const mcpManager = getMcpManager();
    if (!mcpManager) return _noMcp();
    try {
      if (typeof mcpManager.setServerEnabled !== "function") {
        return { success: false, error: "MCP manager does not support setServerEnabled" };
      }
      const status = await mcpManager.setServerEnabled(name, enabled !== false);
      _usrInvalidate();
      return { success: true, enabled: enabled !== false, status };
    } catch (e) {
      return _fail(e);
    }
  });

  ipcMain.handle("mcp-test-server", async (event, name) => {
    const mcpManager = getMcpManager();
    if (!mcpManager) return _noMcp();
    try {
      await mcpManager.startServer(name);
      const tools = mcpManager.getServerStatus(name)?.tools || [];
      return { success: true, tools, toolCount: tools.length };
    } catch (e) {
      return _fail(e);
    }
  });

  ipcMain.handle("mcp-get-tools", _allTools);

  // Catalog of installable MCP apps (single source: mcp-catalog.js).
  // Renderer (Extensions tab) and preload bridges read from here.
  ipcMain.handle("mcp-catalog", async () => {
    try {
      const { getCatalog } = require("../mcp/mcp-manager");
      return { success: true, catalog: getCatalog() };
    } catch (e) {
      return { ..._fail(e), catalog: [] };
    }
  });

  ipcMain.handle("mcp-server-status", async (event, id) => {
    const mcpManager = getMcpManager();
    if (!mcpManager) return null;
    return mcpManager.getServerStatus(id);
  });
}

// SECURITY SETTINGS + URL CHECK — one owner for the last 4 channels.
function _registerSecuritySettingsHandlers(
  ipcMain,
  { loadConfig, saveConfig, getToolExecutor, getIntegrationManager },
) {
  // ============================================
  // SECURITY SETTINGS + URL CHECK
  // ============================================
  ipcMain.handle("save-security-setting", async (event, { setting, enabled }) => {
    try {
      // [2026-11-23 11:28 code review] No allow-list used to mean: a misspelled key persisted, the toggle showed ON, and the
      // gate (which reads its own fixed key) never saw it — "I enabled the camera and it still does not work", with no
      // error anywhere. Writes are now restricted to the gate's real vocabulary, and the refusal names what was asked.
      const { checkSecurityKey } = require("../shared/security-setting-keys");
      const _key = checkSecurityKey(setting);
      if (!_key.ok) {
        logger.warn(`[Security] refused unknown setting write: ${String(setting)}`);
        return { success: false, error: _key.error };
      }
      const config = loadConfig();
      config.security = config.security || {};
      config.security[_key.key] = !!enabled;
      const _saved = saveConfig(config);
      if (!_saved || _saved.success !== true) {
        return { success: false, error: (_saved && _saved.error) || "config write failed" };
      }
      const toolExecutor = getToolExecutor();
      if (toolExecutor) toolExecutor.developerMode = config.security.developerMode === true;
      return { success: true, setting: _key.key, enabled: !!enabled };
    } catch (e) {
      return _fail(e);
    }
  });

  ipcMain.handle("check-url", async (event, url) => {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
      return { ok: res.ok, status: res.status };
    } catch (e) {
      return { ok: false, error: _failMsg(e) };
    }
  });

  ipcMain.handle("get-resolved-integration-capabilities", async () => {
    // [GHOST-FALLBACK FIX 2026-11-08] Both original fallbacks were ghost member
    // calls: ../integrations (index) exports only { IntegrationManager, Gmail,
    // Calendar } — never getResolvedCapabilities; registry/catalog exports
    // { WAVE1_INTEGRATION_CATALOG, listCapabilityDescriptors,
    // getCapabilityDescriptor } — never getAll. typeof guards made them silent
    // no-ops, so this channel ALWAYS returned []. Real method lives on the
    // IntegrationManager instance (manager.js getResolvedCapabilities ->
    // resolveAllIntegrationDescriptors). Wire it the same way the sibling
    // "integration-list" handler does: via the getIntegrationManager dep.
    try {
      const integrationManager = getIntegrationManager();
      if (integrationManager && typeof integrationManager.getResolvedCapabilities === "function") {
        return await integrationManager.getResolvedCapabilities();
      }
      return [];
    } catch (e) {
      return [];
    }
  });

  ipcMain.handle("delete-channel", async (event, channelName) => {
    try {
      const config = loadConfig();
      if (config.channels?.[channelName]) {
        delete config.channels[channelName];
        saveConfig(config);
        return { success: true, message: `${channelName} disconnected and removed` };
      }
      return { success: false, error: "Channel not found" };
    } catch (e) {
      return _fail(e);
    }
  });
}

function register(ipcMain, deps) {
  const { getIntegrationManager, getMcpManager, loadConfig, saveConfig, getToolExecutor } = deps;
  // Single owner (debt beat 1758): mcp-get-tools is the same channel body under a
  // second name. Registration ORDER is unchanged (pinned by ipc-smoke).
  const _allTools = async () => {
    const m = getMcpManager();
    return m ? m.getAllTools() : [];
  };
  _registerSecurityStatusHandlers(ipcMain);
  _registerIntegrationHandlers(ipcMain, { getIntegrationManager, loadConfig, saveConfig });
  _registerMcpServerLifecycle(ipcMain, getMcpManager, _allTools);
  _registerMcpCatalogAndStatusHandlers(ipcMain, getMcpManager, _allTools);
  _registerSecuritySettingsHandlers(ipcMain, { loadConfig, saveConfig, getToolExecutor, getIntegrationManager });
}

module.exports = { register };
