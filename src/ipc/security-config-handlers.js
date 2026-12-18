/**
 * Security / Config / Schedule / HQ / Trial Handlers
 * Extracted from main.js — Wave 3
 *
 * Handles: save-config, save-context-profile, save-security, load-security,
 *          get-av-security-status, get-trusted-sources, save-trusted-sources,
 *          auto-trust-owner, schedule-task, hq.getInstanceInfo, trial.status
 */

// ─── save-config post-save cascade (one owner per mechanism) ────────────────

// Advanced tab → Log Detail Level, applied on save (2026-08-23 wiring).
function _applySavedLogLevel(config) {
  try {
    const _lvl = config?.advanced?.dev?.logLevel || "normal";
    if (_lvl === "debug") process.env.YOY_DEBUG = "true";
    else if (_lvl === "verbose") process.env.VERBOSE = "true";
    else {
      delete process.env.YOY_DEBUG;
      delete process.env.VERBOSE;
    }
  } catch (e) {
    console.log("[CONFIG] log-level apply skipped:", e.message);
  }
}

// Sync lifecycle pins when full config is saved
function _syncLifecycleFromSavedConfig(loadConfig) {
  try {
    require("../runtime/lifecycle").updateFromConfig(loadConfig());
  } catch (e) {
    console.log("[CONFIG] lifecycle pin sync skipped:", e.message);
  }
}

// Propagate config to RoutineAgent so ProactiveTick toggle takes effect immediately
function _syncRoutineAgentFromSavedConfig(loadConfig) {
  try {
    require("../runtime/routine-agent").routineAgent.setConfig(loadConfig());
  } catch (e) {
    console.log("[CONFIG] routineAgent config sync skipped:", e.message);
  }
}

// Clear provider SDK cache so new API keys take effect immediately (no restart needed)
function _clearProviderSdkCacheOnSave() {
  try {
    require("../runtime/sdk/providers").clearProviderCache();
  } catch (e) {
    console.log("[CONFIG] provider cache clear skipped:", e.message);
  }
}

// [P0-MODELUX] affinity pins guard prefix-cache warmth within a STABLE key list; any key reorder/promotion inverts user intent, so any change drops all pins.
function _clearAffinityIfApiKeysChanged(loadConfig, _prevApiKeysRaw) {
  try {
    const _newApiKeysRaw = JSON.stringify(loadConfig()?.apiKeys || []);
    if (_prevApiKeysRaw !== null && _newApiKeysRaw !== _prevApiKeysRaw) {
      const _dropped = require("../runtime/sdk/agent-helpers").clearAllProviderAffinity();
      console.log(`[CONFIG] apiKeys changed — cleared ${_dropped} provider-affinity pin(s)`);
    }
  } catch (e) {
    console.log("[CONFIG] affinity clear skipped:", e.message);
  }
}

// DCI summarizer re-resolves here — boot-captured keys 401'd mid-session until restart.
function _refreshDciProvidersOnSave(getMemorySystem, loadConfig) {
  try {
    const _ms = typeof getMemorySystem === "function" ? getMemorySystem() : null;
    if (_ms && typeof _ms.refreshProviders === "function") {
      const _fresh = loadConfig() || {};
      const _keys = _fresh.apiKeys || [];
      const _refreshed = _ms.refreshProviders({
        apiKeys: _keys,
        primaryProvider: _keys.length > 0 ? _keys[0].provider || null : null,
      });
      if (!_refreshed) {
        console.log("[CONFIG] DCI provider refresh found no usable key (summarizer stays as-is)");
      }
    }
  } catch (e) {
    console.log("[CONFIG] DCI provider refresh skipped:", e.message);
  }
}

// v1.5.213: broadcast config-saved so the renderer model indicator refreshes immediately.
function _broadcastConfigSaved(deps, config) {
  try {
    const _w = deps.mainWindow?.webContents;
    if (_w && !_w.isDestroyed()) _w.send("config-saved", { groups: Object.keys(config || {}) });
  } catch (e) {
    console.log("[CONFIG] config-saved broadcast skipped:", e.message);
  }
}

// save-config: snapshot keys, persist, then run the immediate-apply cascade above.
function _saveConfigHandler(deps, event, config) {
  const { saveConfig, loadConfig, telemetry, getMemorySystem } = deps;
  // [P0-MODELUX] snapshot apiKeys BEFORE saveConfig — feeds the affinity clear below.
  const _prevApiKeysRaw = (() => {
    try {
      return JSON.stringify(loadConfig()?.apiKeys || []);
    } catch (_) {
      return null;
    }
  })();
  const result = saveConfig(config);
  _applySavedLogLevel(config);
  if (telemetry && result?.success) {
    telemetry.logEvent(
      "settings_saved",
      {
        settingsGroup: "config",
        keysChanged: Object.keys(config || {}),
      },
      { process: "main" },
    );
  }
  _syncLifecycleFromSavedConfig(loadConfig);
  _syncRoutineAgentFromSavedConfig(loadConfig);
  _clearProviderSdkCacheOnSave();
  _clearAffinityIfApiKeysChanged(loadConfig, _prevApiKeysRaw);
  _refreshDciProvidersOnSave(getMemorySystem, loadConfig);
  _broadcastConfigSaved(deps, config);
  return result;
}

// save-security: audit-diff + merge-based persist + live relay/prompt-cache sync.
function _saveSecurityHandler(deps, security) {
  const { loadConfig, saveConfig } = deps;
  // MEASURE 3: Audit log - record every security settings change
  const config = loadConfig();
  const oldSec = config.security || {};
  const changes = [];
  const secKeys = [
    "lockedMode",
    "shell",
    "fileAccess",
    "screenCapture",
    "inputControl",
    "openUrls",
    "desktopAutomation",
    "browserMode",
    "softwareControlApps",
    "appControl",
    "speaker",
    "microphone",
    "imageGeneration",
    "powerMode",
    "requirePcConfirmation",
  ];
  for (const k of secKeys) {
    if (oldSec[k] !== security[k]) changes.push(`${k}: ${oldSec[k]} ? ${security[k]}`);
  }
  try {
    const auditDir = require("../runtime/paths").getPath("securityAudit");
    const { fs, path } = deps;
    fs.mkdirSync(auditDir, { recursive: true });
    const auditFile = path.join(auditDir, "security-settings.log");
    const timestamp = new Date().toISOString();
    const logLine = `${timestamp} ${JSON.stringify(changes)}\n`;
    fs.appendFileSync(auditFile, logLine);
  } catch (e) {
    console.log("[CONFIG] security audit log append skipped:", e.message);
  }
  // Merge (never replace) security fields so partial payloads keep developerMode, camera, etc.
  config.security = { ...config.security, ...security };
  const result = saveConfig(config);
  // Sync security to live relay + SDK prompt cache now (parity with save-personality).
  try {
    const deps2 = global.YOY_GET_RELAY;
    if (typeof deps2 === "function") {
      const relay = deps2();
      if (relay) {
        relay.config = loadConfig();
        // [2026-12-12] Also hand the new security to the live SDK agent. Without
        // this, granting Desktop Automation / Software Control only reached disk:
        // the in-memory config stayed stale and use_app stayed dormant until restart.
        if (relay.yar && typeof relay.yar.updateConfig === "function") {
          relay.yar.updateConfig({ security: { ...(config.security || {}) } });
        }
      }
    }
  } catch (e) {
    console.log("[CONFIG] relay config sync skipped:", e.message);
  }
  try {
    const ctx = require("../runtime/sdk/context");
    if (ctx && typeof ctx._flushSystemPromptCache === "function") ctx._flushSystemPromptCache();
  } catch (e) {
    console.log("[CONFIG] prompt-cache flush skipped:", e.message);
  }
  return result;
}

const _DEFAULT_SECURITY = {
  lockedMode: true,
  shell: false,
  fileAccess: false,
  inputControl: false,
  desktopAutomation: false,
  openUrls: false,
  screenCapture: false,
  browserMode: "off",
  browserControl: false,
  speaker: true,
  microphone: true,
  camera: false,
  voiceLanguage: "en-AU",
  imageGeneration: true,
  mcpPlugins: false,
  powerMode: "standard",
};

// UI Language — persisted so search backends can apply exact engine gating
// (#3). The renderer keeps it in localStorage; this mirrors it into config so
// main-process code (search floor / meta-search) can read it too.
function _saveUiLanguageHandler(deps, lang, picked) {
  const { loadConfig, saveConfig } = deps;
  const config = loadConfig();
  if (!config.ui) config.ui = {};
  const tag = String(lang || "")
    .trim()
    .slice(0, 16);
  config.ui.language = tag || "en";
  // langPicked: file-based user-choice marker, immune to localStorage wipes (first-launch picker backstop).
  if (picked) config.ui.langPicked = true;
  return saveConfig(config);
}

function _autoTrustOwnerHandler(deps) {
  const { loadConfig, saveConfig } = deps;
  const config = loadConfig();
  if (!config.trustedSources) config.trustedSources = [];
  const ownerEntry = {
    url: "owner",
    name: "Device Owner",
    trustedAt: new Date().toISOString(),
    auto: true,
  };
  // Replace existing owner entry if present
  config.trustedSources = config.trustedSources.filter((s) => s.url !== "owner" && s.name !== "Device Owner");
  config.trustedSources.unshift(ownerEntry);
  return saveConfig(config);
}

// [#925] schedule via routineAgent(task, when, prompt) — runtime/scheduler exports only the class, so scheduler.scheduleTask was always undefined.
function _scheduleTaskHandler(payload) {
  try {
    const { routineAgent } = require("../runtime/routine-agent");
    const p = payload || {};
    const task = p.task || p.message || p.name || "Scheduled task";
    const when =
      p.schedule ||
      p.when ||
      (p.intervalMs ? `every ${Math.max(1, Math.round(Number(p.intervalMs) / 60000))} minutes` : "");
    if (!when) {
      return {
        success: false,
        error: 'Missing schedule — provide `schedule`/`when` (e.g. "every day at 9am") or `intervalMs`.',
      };
    }
    const result = routineAgent.scheduleTask(task, when, p.prompt);
    if (!result || result.error) {
      return { success: false, error: (result && result.error) || "Scheduling failed" };
    }
    return {
      success: true,
      taskId: result.taskId,
      scheduledFor: result.scheduledFor,
      type: result.type,
      humanWhen: result.humanWhen,
    };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

function _hqInstanceInfoHandler(HQ_CONFIG) {
  return {
    instanceName: HQ_CONFIG?.name || "YOY",
    version: HQ_CONFIG?.version || "1.0.0",
    buildId: HQ_CONFIG?.buildId || "unknown",
    dataDir: HQ_CONFIG?.dataDir || "",
  };
}

// Charles (Aug 30): restored after loss in security-gate extraction 7953390a; renderer calls it on settings load.
function _desktopSafetyUpdateConfigHandler(config) {
  try {
    const safetyMgr = global._desktopSafetyManager;
    if (!safetyMgr) {
      global._desktopSafetyConfig = config;
      return { success: true, stored: true };
    }
    if (safetyMgr.updateConfig) safetyMgr.updateConfig(config);
    global._desktopSafetyConfig = config;
    return { success: true };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

function registerSecurityConfigHandlers(ipcMain, deps) {
  const { saveConfig, loadConfig, HQ_CONFIG } = deps;

  // ─── Config Save ────────────────────────────────────────────────
  ipcMain.handle("save-config", (event, config) => _saveConfigHandler(deps, event, config));

  // Context Profile — persist to config so Chat Link / Telegram can read it
  ipcMain.handle("save-context-profile", (_, profile) => {
    const config = loadConfig();
    if (!config.context) config.context = {};
    config.context.profile = profile;
    return saveConfig(config);
  });

  // Think Depth — persist to config so Chat Link / Telegram share the same depth
  ipcMain.handle("save-think-depth", (_, depth) => {
    const config = loadConfig();
    if (!config.think) config.think = {};
    config.think.defaultDepth = parseInt(depth, 10) || 0;
    return saveConfig(config);
  });

  // Research Mode — Light / Balanced / Deep, shared by every channel.
  // The research_topic tool reads config.research.mode as its default tier.
  ipcMain.handle("save-research-mode", (_, mode) => {
    const config = loadConfig();
    if (!config.research) config.research = {};
    const valid = ["light", "balanced", "deep"];
    config.research.mode = valid.includes(mode) ? mode : "balanced";
    return saveConfig(config);
  });

  ipcMain.handle("save-ui-language", (_, lang, picked) => _saveUiLanguageHandler(deps, lang, picked));

  // ─── Security Permissions ───────────────────────────────────────
  ipcMain.handle("save-security", async (event, security) => _saveSecurityHandler(deps, security));
  ipcMain.handle("load-security", () => loadConfig().security || _DEFAULT_SECURITY);

  // ─── U6: CAPTCHA solver (Settings → Security card, 2026-11-29) ──
  // Key NEVER goes through save-api-keys (personality-handlers.js:170 rebuilds
  // config.routing.priorityList from that array — a captcha entry would corrupt
  // provider routing). Own persisted slot: config.security.captchaSolver for the
  // switch state, the secret itself in the file-keyring (never in config.json).
  const _CAPTCHA_PROVIDERS = new Set(["2captcha", "capsolver"]);
  const _captchaTier = (() => {
    try {
      return require("../tools/captcha-solver-tier");
    } catch (_e) {
      return null;
    }
  })();

  function _captchaKeyStoreFile() {
    const keyring = require("../runtime/file-keyring");
    // keystore lives beside the data dir config — same boundary as the config file.
    // Order: explicit deps.DATA_DIR (tests) → runtime/paths canonical → cwd last.
    const pathMod = deps.path || require("node:path");
    let dataDir = deps.DATA_DIR || null;
    if (!dataDir) {
      try {
        const p = require("../runtime/paths");
        dataDir = typeof p.getDataDir === "function" ? p.getDataDir() : null;
      } catch (_e) {
        // [W1110] paths module unavailable (test harness) — trail, then cwd fallback
        console.log("[U6] runtime/paths unavailable, captcha key store falls back to cwd:", _e && _e.code);
        dataDir = null;
      }
    }
    if (!dataDir) dataDir = process.cwd();
    return { keyring, pathMod, dataDir };
  }

  function _readCaptchaKey() {
    try {
      const { keyring, pathMod, dataDir } = _captchaKeyStoreFile();
      const ksPath = pathMod.join(dataDir, "system", "captcha-solver.key");
      const fs = deps.fs || require("node:fs");
      if (!fs.existsSync(ksPath)) return "";
      const blob = fs.readFileSync(ksPath, "utf8").trim();
      if (!blob) return "";
      const plain = keyring.decryptString(blob, dataDir);
      return typeof plain === "string" ? plain : "";
    } catch (_e) {
      return "";
    }
  }

  function _writeCaptchaKey(key) {
    const { keyring, pathMod, dataDir } = _captchaKeyStoreFile();
    const fs = deps.fs || require("node:fs");
    const dir = pathMod.join(dataDir, "system");
    fs.mkdirSync(dir, { recursive: true });
    const ksPath = pathMod.join(dir, "captcha-solver.key");
    if (!key) {
      try {
        fs.unlinkSync(ksPath);
      } catch (_e) {
        // [W1110] expected on first clear (file absent = goal reached) — trail only
        console.log("[U6] captcha key file already absent on clear:", _e && _e.code);
      }
      return;
    }
    const blob = keyring.encryptString(key, dataDir);
    const { writeFileAtomicSync } = require("../runtime/util/atomic-write");
    writeFileAtomicSync(ksPath, blob + "\n", { mode: 0o600 });
  }

  function _captchaStatus() {
    const config = loadConfig();
    const stored = (config.security && config.security.captchaSolver) || {};
    const provider = String(stored.provider || "none");
    const requested = stored.requested === true;
    const key = _readCaptchaKey();
    const enabled = Boolean(stored.enabled && _CAPTCHA_PROVIDERS.has(provider) && key);
    return {
      enabled,
      provider: enabled ? provider : "none",
      keyConfigured: Boolean(key),
      // dispatch A2: ON with no key -> stays off + "Needs a key" (chip shows the
      // intent even before a provider is picked — the select unlocks then)
      status: enabled ? "ready" : requested ? "needs-a-key" : "off",
    };
  }

  function _wireCaptchaTier() {
    if (!_captchaTier || typeof _captchaTier.__setConfigProvider !== "function") return;
    _captchaTier.__setConfigProvider(() => {
      const st = _captchaStatus();
      const enabled = Boolean(st.enabled && _CAPTCHA_PROVIDERS.has(st.provider));
      return { enabled, provider: enabled ? st.provider : "", key: enabled ? _readCaptchaKey() : "" };
    });
  }

  ipcMain.handle("captcha-settings-save", async (event, { enabled, provider } = {}) => {
    try {
      const config = loadConfig();
      const wantsOn = enabled === true;
      const wantedProvider = String(provider || "none")
        .trim()
        .toLowerCase();
      // whitelist: anything outside {2captcha, capsolver} is rejected (A3)
      const allowed = wantedProvider === "none" || _CAPTCHA_PROVIDERS.has(wantedProvider);
      const providerToStore = allowed ? wantedProvider : "none";
      const key = _readCaptchaKey();
      // A2: ON with no key must NOT enable — stays off, status "needs-a-key"
      const canEnable = wantsOn && providerToStore !== "none" && Boolean(key);
      const finalEnabled = canEnable;
      config.security = config.security || {};
      config.security.captchaSolver = {
        ...(config.security.captchaSolver || {}),
        enabled: finalEnabled,
        requested: wantsOn, // A2: user intent survives — UI shows "needs-a-key" until a key lands
        provider: providerToStore,
      };
      const result = deps.saveConfig(config);
      _wireCaptchaTier();
      const st = _captchaStatus();
      return {
        success: !result || result.success !== false,
        ...st,
      };
    } catch (e) {
      return { success: false, error: String((e && e.message) || e) };
    }
  });

  ipcMain.handle("captcha-settings-load", async () => {
    const st = _captchaStatus();
    return { success: true, ...st };
  });

  ipcMain.handle("captcha-key-save", async (event, { key } = {}) => {
    try {
      const trimmed = String(key || "").trim();
      if (trimmed) {
        _writeCaptchaKey(trimmed);
      } else {
        _writeCaptchaKey("");
      }
      // key saved → re-evaluate enablement: a stored switch that was waiting
      // for a key (requested=true + provider picked) can now go live
      const config = loadConfig();
      const stored = (config.security && config.security.captchaSolver) || {};
      const keyNow = _readCaptchaKey();
      const canEnable = Boolean(stored.requested && _CAPTCHA_PROVIDERS.has(stored.provider) && keyNow);
      const canDisable = Boolean(stored.enabled && !keyNow);
      if (canEnable !== stored.enabled) {
        config.security.captchaSolver = { ...stored, enabled: canEnable };
        deps.saveConfig(config);
      }
      _wireCaptchaTier();
      const st = _captchaStatus();
      return { success: true, ...st };
    } catch (e) {
      return { success: false, error: String((e && e.message) || e) };
    }
  });

  // boot: wire the tier to the persisted config (UI value wins over env)
  _wireCaptchaTier();

  // C2: Chatroom needs to know speaker/mic security state
  ipcMain.handle("get-av-security-status", async () => {
    const config = loadConfig();
    const sec = config.security || {};
    return {
      speakerAllowed: sec.speaker !== false, // default true
      micAllowed: sec.microphone !== false, // default true
    };
  });

  // ─── Trusted Sources ────────────────────────────────────────────
  ipcMain.handle("get-trusted-sources", () => {
    const config = loadConfig();
    return config.trustedSources || [];
  });

  ipcMain.handle("save-trusted-sources", (event, sources) => {
    const config = loadConfig();
    config.trustedSources = sources;
    return saveConfig(config);
  });

  ipcMain.handle("auto-trust-owner", () => _autoTrustOwnerHandler(deps));

  // ─── Schedule ───────────────────────────────────────────────────
  ipcMain.handle("schedule-task", async (event, payload) => _scheduleTaskHandler(payload));

  // ─── HQ Instance Info ───────────────────────────────────────────
  ipcMain.handle("hq.getInstanceInfo", () => _hqInstanceInfoHandler(HQ_CONFIG));

  // ─── Trial Status ───────────────────────────────────────────────
  ipcMain.handle("trial.status", () => {
    const config = loadConfig();
    return config.trial || { active: false };
  });

  // ─── Desktop Safety Config ──────────────────────────────────────
  ipcMain.handle("desktop-safety:update-config", async (_e, config) => _desktopSafetyUpdateConfigHandler(config));
}

module.exports = { registerSecurityConfigHandlers };
