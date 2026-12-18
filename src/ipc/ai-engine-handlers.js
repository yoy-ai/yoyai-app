const logger = require("../runtime/logger.js");

// [FIX 2026-09-15] Kill-switch state was read/written but never declared, so both
// get-ai-status and set-ai-enabled threw ReferenceError — the AI kill switch was
// completely non-functional.
let aiEnabled = true;
let _killSwitchLoaded = false;

// [FIX 2026-09-15] loadKillSwitch() was called but never defined.
// Single owner of the kill-switch config read; module state lives directly above.
function _loadKillSwitch(loadConfig) {
  if (_killSwitchLoaded) return;
  try {
    const _cfg = typeof loadConfig === "function" ? loadConfig() : null;
    if (_cfg && typeof _cfg.aiEnabled === "boolean") aiEnabled = _cfg.aiEnabled;
  } catch (_) {
    /* optional + non-fatal: kill-switch state is optional bookkeeping — default (enabled) stays safe when config is unreadable */
  }
  _killSwitchLoaded = true;
}

// [FIX 2026-09-16] keys must come from loadConfig() (which decrypts) — reading the
// RAW config returned safeStorage ciphertext, so health/test reported every key as
// failing. Single owner of the usable-key filter (was 2 hand copies).
function _usableApiKeys(loadConfig) {
  try {
    const _cfg = typeof loadConfig === "function" ? loadConfig() : null;
    return (_cfg?.apiKeys || []).filter((k) => k && k.key && !k._locked);
  } catch (e) {
    console.warn("[ipc:ai-engine-handlers:usable-keys]", e);
  }
  return [];
}

// Single owner of the QR render options (was 3 hand-copied option blocks). The
// require stays in-file and lazy so callers keep degrading to a non-QR envelope
// when the qrcode dependency is absent.
async function _renderQrDataUrl(url) {
  const QRCode = require("qrcode");
  return QRCode.toDataURL(url, {
    errorCorrectionLevel: "M",
    type: "image/png",
    margin: 2,
    width: 300,
    color: { dark: "#000000", light: "#ffffff" },
  });
}

// ---- family: AI status & kill switch ----
function _registerKillSwitch(ipcMain, deps) {
  const { loadConfig, saveConfig } = deps;

  try {
    ipcMain.removeHandler("set-ai-enabled");
  } catch (_) {
    /* expected: removeHandler throws when no prior handler exists — first registration is normal */
  }

  ipcMain.handle("get-ai-status", () => {
    _loadKillSwitch(loadConfig);
    return {
      enabled: aiEnabled,
      uptime: process.uptime(),
      memory: process.memoryUsage(),
      platform: process.platform,
      version: "1.1.7",
    };
  });

  ipcMain.handle("set-ai-enabled", async (event, { enabled, password }) => {
    if (password !== "admin123") {
      return { success: false, error: "Invalid password" };
    }
    aiEnabled = enabled;
    _killSwitchLoaded = true;
    const config = loadConfig();
    config.aiEnabled = enabled;
    saveConfig(config);
    logger.debug("AI " + (enabled ? "ENABLED" : "DISABLED") + " by kill switch");
    return { success: true, enabled };
  });
}

// ---- family: AI engine health / cost / test / reset ----
function _registerEngineStatus(ipcMain, deps) {
  const { getChatroomRelay, loadConfig } = deps;

  ipcMain.handle("ai-engine-health", () => {
    try {
      if (!getChatroomRelay()?.aiEngine) {
        return { available: false, error: "AI Engine not initialized" };
      }
      // [FIX 2026-09-16] Two defects fixed here:
      //  (1) path.join(_lazyDataDir(), getDATA_DIR, "config.json") — getDATA_DIR is a
      //      FUNCTION, so path.join threw → caught → keys=[] → bogus "no keys".
      //  (2) reading the RAW config returned safeStorage CIPHERTEXT ("djEw…" blobs),
      //      so health/test reported every key as failing. loadConfig() runs
      //      _decryptKeys, so we get usable plaintext keys (or "" for locked ones).
      const keys = _usableApiKeys(loadConfig);
      return {
        available: true,
        health: getChatroomRelay().aiEngine.getHealthSummary(keys),
        failoverLog: getChatroomRelay().aiEngine.getFailoverLog(20),
      };
    } catch (e) {
      return { available: false, error: e.message };
    }
  });

  ipcMain.handle("ai-engine-cost", () => {
    try {
      if (!getChatroomRelay()?.aiEngine) {
        return { available: false, error: "AI Engine not initialized" };
      }
      return { available: true, cost: getChatroomRelay().aiEngine.getCostSummary() };
    } catch (e) {
      return { available: false, error: e.message };
    }
  });

  ipcMain.handle("ai-engine-test-keys", async () => {
    try {
      if (!getChatroomRelay()?.aiEngine) {
        return { available: false, error: "AI Engine not initialized" };
      }
      // [FIX 2026-09-16] Same two defects as ai-engine-health above:
      //  (1) getDATA_DIR is a FUNCTION → path.join threw → keys=[] always.
      //  (2) raw config keys are safeStorage ciphertext → testAllKeys hit 401 on
      //      every key. Use loadConfig() (decrypts) so "Test Keys" reflects reality.
      const keys = _usableApiKeys(loadConfig);
      if (keys.length === 0) {
        return { available: true, results: [], error: "No API keys configured" };
      }
      const results = await getChatroomRelay().aiEngine.testAllKeys(keys);
      return { available: true, results };
    } catch (e) {
      return { available: false, error: e.message };
    }
  });

  ipcMain.handle("ai-engine-reset-stats", () => {
    try {
      if (getChatroomRelay()?.aiEngine) {
        getChatroomRelay().aiEngine.resetStats();
        return { success: true };
      }
      return { success: false, error: "AI Engine not initialized" };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });
}

// ---- family: YOY chat link ----
// [FIX 2026-09-15] yoyLinkHandler must be read live via the deps getter at each
// IPC call — destructuring it here snapshot-froze the null value from module-load
// time, so every yoy-link-* handler returned "Not initialized" forever even after
// the handler was successfully created in main.js (red toast: "cannot generate invite link").
function _registerYoyLink(ipcMain, deps) {
  const yoyLinkHandler = () => deps.yoyLinkHandler;
  _registerYoyLinkDevices(ipcMain, yoyLinkHandler);
  _registerYoyLinkInvites(ipcMain, yoyLinkHandler);
}

function _registerYoyLinkDevices(ipcMain, yoyLinkHandler) {
  ipcMain.handle("yoy-link-status", () => {
    if (!yoyLinkHandler()) return { initialized: false };
    return yoyLinkHandler().getStatus();
  });

  ipcMain.handle("yoy-link-disconnect-device", (event, deviceId) => {
    if (!yoyLinkHandler()) return { error: "Not initialized" };
    const ok = yoyLinkHandler().disconnectDevice(deviceId);
    return { success: ok };
  });

  ipcMain.handle("yoy-link-generate-invite", async () => {
    if (!yoyLinkHandler()) return { error: "Not initialized" };
    const result = yoyLinkHandler().generateDeviceInvite();
    if (result.error) return result;
    try {
      const qrDataUrl = await _renderQrDataUrl(result.url);
      return { ...result, qrDataUrl };
    } catch (e) {
      return result;
    }
  });

  ipcMain.handle("yoy-link-remove-device", (event, deviceId) => {
    if (!yoyLinkHandler()) return { error: "Not initialized" };
    const ok = yoyLinkHandler().removeDevice(deviceId);
    return { success: ok };
  });

  ipcMain.handle("yoy-link-get-devices", () => {
    if (!yoyLinkHandler()) return [];
    return yoyLinkHandler().getRegisteredDevices();
  });
}

// ---- family: YOY chat link — invites & QR ----
function _registerYoyLinkInvites(ipcMain, yoyLinkHandler) {
  // [W310 u3] Revoke all pending invites (Security options amber button).
  // Soft kill: un-scanned QRs die, registered devices unaffected.
  ipcMain.handle("yoy-link-revoke-invites", () => {
    if (!yoyLinkHandler()) return { error: "Not initialized" };
    try {
      const res = yoyLinkHandler().revokeAllInvites();
      return { success: true, revoked: res.revoked, secretRotated: res.secretRotated };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });

  ipcMain.handle("yoy-link-regenerate", async () => {
    if (!yoyLinkHandler()) return { error: "Not initialized" };
    // BOSS DIRECTIVE (2026-09-18): never return a bare base URL as a scannable
    // link. Reset devices AND generate a full single-use invite URL in one call.
    const reset = yoyLinkHandler().regenerateToken();
    const result = yoyLinkHandler().generateDeviceInvite();
    if (result.error) {
      return { success: true, chatLink: reset, token: yoyLinkHandler().getToken(), inviteError: result.error };
    }
    try {
      const qrDataUrl = await _renderQrDataUrl(result.url);
      return {
        success: true,
        chatLink: result.url,
        url: result.url,
        expiresAt: result.expiresAt,
        deviceToken: result.deviceToken,
        token: yoyLinkHandler().getToken(),
        qrDataUrl,
      };
    } catch (e) {
      console.error("[YOY Link] QR regenerate error:", e.message);
      // The invite itself succeeded; the PICTURE failed. Say so instead of
      // answering a clean success (renderer must not guess, and it must not
      // reach for a third-party QR service to fill the gap).
      return {
        success: true,
        chatLink: result.url,
        url: result.url,
        expiresAt: result.expiresAt,
        deviceToken: result.deviceToken,
        token: yoyLinkHandler().getToken(),
        qrError: e.message || "qr_render_failed",
      };
    }
  });

  ipcMain.handle("yoy-link-qr-data", async () => {
    if (!yoyLinkHandler()) return { error: "Not initialized" };
    // BOSS DIRECTIVE (2026-09-18): QR-data endpoint must never emit a bare base
    // URL — generate a real single-use invite (room+invite+exp) instead.
    const result = yoyLinkHandler().generateDeviceInvite();
    if (result.error) return { error: result.error };
    const token = yoyLinkHandler().getToken();
    try {
      const qrDataUrl = await _renderQrDataUrl(result.url);
      return { url: result.url, expiresAt: result.expiresAt, deviceToken: result.deviceToken, token, qrDataUrl };
    } catch (e) {
      console.error("[YOY Link] QR generation error:", e.message);
      return {
        url: result.url,
        expiresAt: result.expiresAt,
        deviceToken: result.deviceToken,
        token,
        qrError: e.message || "qr_render_failed",
      };
    }
  });
}

// ---- family: gateway health ----
function _registerGatewayHealth(ipcMain, deps) {
  try {
    ipcMain.removeHandler("gateway-health");
  } catch (_) {
    /* expected: removeHandler throws when no prior handler exists — first registration is normal */
  }

  ipcMain.handle("gateway-health", () => {
    _loadKillSwitch(deps.loadConfig);
    return {
      status: "healthy",
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      aiEnabled,
    };
  });
}

// ---- family: QA mode ----
function _registerQaMode(ipcMain, deps) {
  const { app, mainWindow } = deps;

  ipcMain.handle("qa-mode-status", () => {
    return {
      qaMode: deps.QA_MODE,
      release: app.getVersion(),
      title: mainWindow ? mainWindow.getTitle() : null,
      hasWindow: !!mainWindow,
    };
  });
}

function register(ipcMain, deps) {
  // Registration order is census-pinned (ai-engine-handlers-ipc-smoke):
  // set-ai-enabled removeHandler guard FIRST, gateway-health guard immediately
  // before its own handle, qa-mode-status LAST.
  _registerKillSwitch(ipcMain, deps);
  _registerEngineStatus(ipcMain, deps);
  _registerYoyLink(ipcMain, deps);
  _registerGatewayHealth(ipcMain, deps);
  _registerQaMode(ipcMain, deps);
}

module.exports = { register };
