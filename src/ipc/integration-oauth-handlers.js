/**
 * ComfyUI, Integration, OAuth & Tool IPC Handlers
 * Extracted from main.js — Wave 3 monolith refactor
 * 2026-11-20 row 258: 247-line registrar split into single-owner family
 * registrars (bodies relocated verbatim; per-call closure semantics kept
 * via deps + ctx threading because the smoke suite registers twice in one
 * process and each registration must own its callback-server slot).
 */

// ── Single owner: OAuth → integration-manager connector fan-out ──────────────
// Marks the matching connector(s) connected so the LLM receives their
// tools immediately after user authorizes (no restart needed).
function _syncOAuthConnector(integrationManager, service) {
  try {
    if (!integrationManager) return;
    const syncIds = [];
    if (service === "gmail") syncIds.push("gmail", "google-calendar", "google-drive", "google-tasks");
    else if (service === "google-calendar" || service === "google-drive" || service === "google-tasks")
      syncIds.push(service, "gmail");
    else if (service === "microsoft" || service === "microsoft365" || service === "outlook")
      syncIds.push("microsoft365", "onedrive", "microsoft-calendar", "microsoft-todo", "teams");
    else syncIds.push(service);

    for (const id of syncIds) {
      try {
        const connector = integrationManager.loadConnector(id);
        if (connector?.loadCredentials) connector.loadCredentials();
      } catch (_) {
        /* non-fatal */
      }
    }
  } catch (_) {
    /* non-fatal — connector sync best-effort */
  }
}

// ── Single owner: User Situation Registry cache drop ─────────────────────────
// [usr 2026-12-23] OAuth connect/disconnect changes connector + calendar state,
// but nothing dropped the USR cache — the prompt could keep saying "not
// connected" for up to 60s after the user finished the OAuth flow. Reuses the
// existing never-throwing invalidateSafe() (no new layer).
function _usrInvalidate() {
  try {
    require("../runtime/sdk/user-situation-registry").invalidateSafe();
  } catch (e) {
    console.debug("[usr] oauth invalidate skipped:", (e && e.message) || e); // fail-open
  }
}

// ── Single owner: ComfyUI safety scanner channel ─────────────────────────────
function _registerComfyUiSafetyScanner(ipcMain, deps) {
  const { _safetyScanner } = deps;
  ipcMain.handle("comfyui.scan", async (event, imagePath) => {
    try {
      const result = await _safetyScanner(imagePath);
      return result;
    } catch (err) {
      console.warn("[SafetyScanner] IPC error:", err.message);
      return { allowed: true, reason: "error", details: { error: err.message } };
    }
  });
}

// ── Single owner: integration capability channels ────────────────────────────
function _registerIntegrationCapabilityHandlers(ipcMain, deps) {
  const { integrationManager } = deps;
  ipcMain.handle("integration-capability-catalog", () => {
    if (!integrationManager) return [];
    return integrationManager.getCapabilityCatalog();
  });

  ipcMain.handle("integration-resolved-capabilities", () => {
    if (!integrationManager) return [];
    return integrationManager.getResolvedCapabilities();
  });

  ipcMain.handle("integration-resolved-capability", (event, id) => {
    if (!integrationManager) return null;
    return integrationManager.getResolvedCapability(id);
  });

  ipcMain.handle("integration-info", (event, id) => {
    if (!integrationManager) return null;
    const connector = integrationManager.loadConnector(id);
    return connector ? connector.getInfo() : null;
  });
}

// ── Single owner: OAuth callback server — DELETED 2026-11-21 (debt P2 26.0) ──
// The fixed-port (HQ_CONFIG.ports.oauth, 8897/8877) callback server and its
// EADDRINUSE same-port×20/fallback+1 machinery are GONE: duplicate logic.
// Sole owner is src/integrations/oauth.js connectService(), whose
// _startLocalCallbackServer() listens on an ephemeral port (listen(0)) so the
// redirect URI always matches the actual port and EADDRINUSE is impossible by
// construction. The fixed server had zero consumers beyond the two connect
// handlers that pre-started it, and was the sole source of 1,927 EADDRINUSE
// errors (log noise; "Connect" never depended on it for token exchange).
function _createOAuthCallbackServer() {
  return null;
}

// ── Single owner: oauth.* lifecycle channels ─────────────────────────────────
function _registerOAuthHandlers(ipcMain, deps, helpers) {
  const { oauth } = deps;
  const { startOAuthCallbackServer, syncOAuthConnector } = helpers;
  ipcMain.handle("oauth.connect", async (event, serviceName) => {
    startOAuthCallbackServer();
    const result = await oauth.connectService(serviceName);
    if (result?.success) {
      // CRITICAL: mark connectors connected so LLM tools activate immediately
      syncOAuthConnector(serviceName);
      _usrInvalidate();
    }
    return result;
  });

  ipcMain.handle("oauth.exchange", async (event, { service, code }) => {
    const exchanged = await oauth.exchangeCode(service, code);
    if (!exchanged.success) return exchanged;
    const saved = oauth.saveConnection(service, exchanged.tokens);

    // CRITICAL: mark connectors connected so LLM tools activate immediately
    syncOAuthConnector(service);
    _usrInvalidate();

    return { ...exchanged, ...saved };
  });

  ipcMain.handle("oauth.status", async () => {
    return { success: true, connections: oauth.getConnectionStatus() };
  });

  ipcMain.handle("oauth.refresh", async (event, serviceName) => {
    return await oauth.refreshAccessToken(serviceName);
  });

  ipcMain.handle("oauth.disconnect", async (event, serviceName) => {
    try {
      const result = await oauth.disconnectService(serviceName);
      _usrInvalidate();
      return result;
    } catch (e) {
      return { success: false, error: (e && e.message) || String(e) };
    }
  });

  ipcMain.handle("oauth.save-credentials", async (event, { provider, clientId, clientSecret }) => {
    if (!provider || !clientId) return { success: false, error: "provider and clientId are required." };
    return oauth.saveOAuthCredentials(provider, clientId, clientSecret || "");
  });

  ipcMain.handle("oauth.connect-microsoft", async (event) => {
    startOAuthCallbackServer();
    const result = await oauth.connectService("microsoft");
    if (result?.success) _usrInvalidate();
    return result;
  });

  ipcMain.handle("oauth.check-configured", async (event, serviceName) => {
    return { configured: oauth.checkOAuthConfigured ? oauth.checkOAuthConfigured(serviceName) : false };
  });
}

// ── Single owner: tool bridge channels (web/video/music) ─────────────────────
function _registerToolHandlers(ipcMain, deps) {
  const { loadConfig } = deps;
  // Single owner for the tool-handler (web/video/music) failure envelope.
  const _toolFail = (err) => ({ ok: false, error: err.message });
  // Single owner for the video/music provider-config param merge.
  const _toolParams = (section, provider, params) => {
    const cfg = loadConfig();
    const sect = cfg.security?.enhancements?.[section] || {};
    return Object.assign({ provider: sect.provider || provider, apiKey: sect.apiKey || "" }, params || {});
  };

  ipcMain.handle("tool.web", async (event, { tool, params }) => {
    try {
      const webBrowser = require("../tools/web-browser");
      return await webBrowser.runTool(tool, params || {});
    } catch (err) {
      return _toolFail(err);
    }
  });

  ipcMain.handle("tool.video", async (event, { tool, params }) => {
    try {
      const videoGen = require("../tools/video-gen");
      const mergedParams = _toolParams("videogen", "minimax", params);
      return await videoGen.runTool(tool || "video_generate", mergedParams);
    } catch (err) {
      return _toolFail(err);
    }
  });

  ipcMain.handle("tool.music", async (event, { tool, params }) => {
    try {
      const musicGen = require("../tools/music-gen");
      const mergedParams = _toolParams("musicgen", "elevenlabs", params);
      return await musicGen.runTool(tool || "music_generate", mergedParams);
    } catch (err) {
      return _toolFail(err);
    }
  });
}

function registerIntegrationOauthHandlers(ipcMain, deps) {
  // Per-call state: each registration owns its callback-server slot (the smoke
  // suite registers twice in one process; a module-level slot would leak).
  const ctx = { oauthCallbackServer: null };
  const syncOAuthConnector = (service) => _syncOAuthConnector(deps.integrationManager, service);
  const startOAuthCallbackServer = () => _createOAuthCallbackServer(ctx, deps, syncOAuthConnector);

  _registerComfyUiSafetyScanner(ipcMain, deps);
  _registerIntegrationCapabilityHandlers(ipcMain, deps);
  _registerOAuthHandlers(ipcMain, deps, { startOAuthCallbackServer, syncOAuthConnector });
  _registerToolHandlers(ipcMain, deps);

  // Return startOAuthCallbackServer so main.js can call it at startup
  return { startOAuthCallbackServer };
}

module.exports = { registerIntegrationOauthHandlers, _createOAuthCallbackServer };
