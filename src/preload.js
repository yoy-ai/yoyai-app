const logger = require("./runtime/logger.js");
logger.debug("Preload script loading...");
try {
  const { contextBridge, ipcRenderer, webUtils } = require("electron");
  // [AME Cycle 18] memory/account namespaces live in a sibling part file (sandbox:false, require of sibling parts OK)
  const memoryAccountBridge = require("./preload-parts/memory-account.js");
  const ipcEventsBridge = require("./preload-parts/ipc-events.js"); // AME C646 split
  const browserSensorBridge = require("./preload-parts/browser-sensor.js"); // p29-u005 Browser Sensor panel bridge

  contextBridge.exposeInMainWorld("YOY", {
    // File path helper (Electron 34+ replaces file.path)
    getFilePath: (file) => {
      try {
        return webUtils.getPathForFile(file);
      } catch (e) {
        return null;
      }
    }, // Config
    getConfig: () => ipcRenderer.invoke("get-config"),
    // [2026-11-24] take-once: how many bare "Always Allow" entries the boot migration
    // dropped for this user. The migration used to drop them SILENTLY, which is a lie
    // of omission in a security dialog — the renderer shows the count once and the
    // main process clears it, so it never repeats.
    takeApprovalScopeNotice: () => ipcRenderer.invoke("approval-scope-notice:take"),
    getBuildInfo: () => ipcRenderer.invoke("get-build-info"),
    saveConfig: (config) => ipcRenderer.invoke("save-config", config),
    getBrand: (opts) => ipcRenderer.invoke("get-brand", opts),
    saveContextProfile: (profile) => ipcRenderer.invoke("save-context-profile", profile),
    saveThinkDepth: (depth) => ipcRenderer.invoke("save-think-depth", depth),
    saveResearchMode: (mode) => ipcRenderer.invoke("save-research-mode", mode),
    saveUiLanguage: (lang, picked) => ipcRenderer.invoke("save-ui-language", lang, picked),
    loadConfig: () => ipcRenderer.invoke("get-config"),

    // External Links
    openExternal: (url) => ipcRenderer.invoke("open-external", url),
    openFile: (filePath) => ipcRenderer.invoke("open-file", filePath),
    showItemInFolder: (filePath) => ipcRenderer.invoke("show-item-in-folder", filePath),
    // [Universal File Delivery Phase 2] Fetch URL for Chat Link / browser access.
    // Click-time invocation — token rotates on app restart, so URLs are never
    // persisted in history; the button re-requests a fresh URL every click.
    getFileLink: (filePath) => ipcRenderer.invoke("get-file-link", filePath),
    openWithDialog: (filePath) => ipcRenderer.invoke("open-with-dialog", filePath),
    downloadFile: ({ sourcePath, filename }) => ipcRenderer.invoke("download-file", { sourcePath, filename }),
    downloadAndOpen: (url, filename) => ipcRenderer.invoke("download-and-open", { url, filename }),
    downloadSaveAs: (url, filename) => ipcRenderer.invoke("download-save-as", { url, filename }),
    saveDataUri: (dataUri, filename) => ipcRenderer.invoke("save-data-uri", { dataUri, filename }),
    // Link Preview (Open Graph metadata for URL cards)
    fetchOG: (url) => ipcRenderer.invoke("fetch-og", url),

    // Fetch Models
    fetchModels: (args) => ipcRenderer.invoke("fetch-models", args),
    probeCustomEndpoint: (args) => ipcRenderer.invoke("probe-custom-endpoint", args),
    lookupModelOracle: (args) => ipcRenderer.invoke("lookup-model-oracle", args),

    // Whitelisted invoke — only known channels allowed (no generic gateway)
    invoke: (channel, ...args) => {
      const _wl = [
        "check-whatsapp-status",
        "weixin-get-qr",
        "weixin-check-qr",
        "get-hardware-info",
        "getConfig",
        "knowledge-clear",
        "knowledge-delete",
        "knowledge-list",
        "lookup-model-oracle",
        "mlx-get-status",
        "mlx-install",
        "mlx-start-server",
        "mlx-stop-server",
        "ollama-pull",
        "ollama-status",
        "probe-custom-endpoint",
        "save-security-setting",
        "saveConfig",
        "save-context-profile",
        "save-think-depth",
        "save-research-mode",
        "sc.connect",
        "sc.disconnect",
        "sc.generateCustom",
        "sc.getConfig",
        "sc.scan",
        "send-message",
        "stt:transcribe-local",
        "test-twilio",
        "tts:kokoro-speak",
        "tts:kokoro-status",
        "media:to-mp4",
        "tts:native-speak",
        "tts:native-voices",
        "readDirTree",
        "readFileForAnalysis",
        "gitAction",
        "get-security-status",
        "save-advanced-setting",
        "load-security",
        "desktop-safety:update-config",
        "get-build-config",
        "optimize-memory",
        // t2bs team panel (#3358): handler lives in ipc/workspace-handlers.js;
        // channel was never whitelisted -> G5 blocked + runtime "Blocked:" reject.
        "list-support-agents",
        "tts:piper-speak",
        "integration-connect",
        // email connect wizard calls these through YOY.invoke(); they were never
        // whitelisted so every call rejected with "IPC blocked: <channel>"
        // (Connect silently failed, Extensions-tab Remove did nothing).
        "integration-disconnect",
        "email-accounts-add",
        "email-accounts-remove",
        "file-exists",
        // [2026-12-24] 3D preview (rich-card-3d.js) needs raw model bytes
        "read-file-b64",
        "account:updateProfile",
        "tts:enhanced-speak",
        "app:set-behaviour",
        // [2026-12-24] main-chatroom interactive card button tap (ipc/card-tap-handlers.js)
        "card-tap",
      ];
      if (!_wl.includes(channel)) return Promise.reject(new Error("IPC blocked: " + channel));
      return ipcRenderer.invoke(channel, ...args);
    },

    // Messages
    // Supports both: sendMessage(sessionId, message) and sendMessage({sessionId, message})
    sendMessage: (sessionIdOrOptions, message, options = {}) => {
      // Handle both calling conventions
      if (typeof sessionIdOrOptions === "object") {
        // Called with object: sendMessage({sessionId, message})
        return ipcRenderer.invoke("send-message", { ...sessionIdOrOptions });
      } else {
        // Called with args: sendMessage(sessionId, message)
        return ipcRenderer.invoke("send-message", { sessionId: sessionIdOrOptions, message, ...options });
      }
    },

    // Channel connections
    connectTelegram: (config) => ipcRenderer.invoke("connect-telegram", config),
    sendTelegram: (config) => ipcRenderer.invoke("send-telegram", config),
    connectDiscord: (config) => ipcRenderer.invoke("connect-discord", config),
    sendDiscord: (config) => ipcRenderer.invoke("send-discord", config),
    connectSlack: (config) => ipcRenderer.invoke("connect-slack", config),
    sendSlack: (config) => ipcRenderer.invoke("send-slack", config),
    connectTwilio: (config) => ipcRenderer.invoke("connect-twilio", config),

    // Channel Status Checking
    checkTelegramStatus: (botToken) => ipcRenderer.invoke("check-telegram-status", { botToken }),
    checkDiscordStatus: (botToken) => ipcRenderer.invoke("check-discord-status", { botToken }),
    checkSlackStatus: (token) => ipcRenderer.invoke("check-slack-status", { token }),
    checkWhatsAppStatus: (phoneNumberId, accessToken) =>
      ipcRenderer.invoke("check-whatsapp-status", { phoneNumberId, accessToken }),
    checkTwilioStatus: (accountSid, authToken) => ipcRenderer.invoke("check-twilio-status", { accountSid, authToken }),
    getAllChannelStatuses: () => ipcRenderer.invoke("get-all-channel-statuses"),
    saveChannel: (channelName, config) => ipcRenderer.invoke("save-channel", { channelName, config }),
    testTelegram: (botToken) => ipcRenderer.invoke("check-telegram-status", { botToken }),
    deleteChannel: (channelName) => ipcRenderer.invoke("delete-channel", channelName),

    // Cloudflare Tunnel
    tunnelStart: (opts) => ipcRenderer.invoke("tunnel-start", opts || { mode: "quick" }),
    tunnelStop: () => ipcRenderer.invoke("tunnel-stop"),
    tunnelStatus: () => ipcRenderer.invoke("tunnel-status"),
    tunnelDownload: () => ipcRenderer.invoke("tunnel-download"),

    // Sessions
    createSession: () => ipcRenderer.invoke("create-session"),
    getSession: (sessionId) => ipcRenderer.invoke("get-session", sessionId),
    clearSession: (sessionId) => ipcRenderer.invoke("clear-session", sessionId),
    clearChat: () => ipcRenderer.invoke("clear-chat"),
    resetPersonality: () => ipcRenderer.invoke("reset-personality"),
    wipeMemory: () => ipcRenderer.invoke("wipe-memory"),
    factoryReset: () => ipcRenderer.invoke("factory-reset"),
    abortMission: () => ipcRenderer.invoke("abort-mission"),

    // B2 fix: channel name must match main.js handler (test-model, not test-api)
    testAPI: (apiKey, model) => ipcRenderer.invoke("test-model", { apiKey, model }),

    // API Key Management
    validateApiKey: (args) => ipcRenderer.invoke("validate-api-key", args),
    apiHealthGetStatus: () => ipcRenderer.invoke("api-health:get-status"),
    // [LAUNCH-READINESS row 837] ask the RUNTIME vision owner which provider/model serves vision
    visionResolveRuntime: (args) => ipcRenderer.invoke("vision-resolve:runtime", args),
    apiHealthCheckNow: (args) => ipcRenderer.invoke("api-health:check-now", args),
    apiHealthCheckAll: () => ipcRenderer.invoke("api-health:check-all"),
    onApiHealthChange: (cb) => {
      const ch = "api-health-change";
      ipcRenderer.removeAllListeners(ch);
      ipcRenderer.on(ch, (_, d) => cb(d));
    },
    saveApiKeys: (keys) => ipcRenderer.invoke("save-api-keys", { keys }),
    loadApiKeys: () => ipcRenderer.invoke("load-api-keys"),
    saveRouting: (routing) => ipcRenderer.invoke("save-routing", routing),
    loadRouting: () => ipcRenderer.invoke("load-routing"),

    // Security
    saveSecurity: (security) => ipcRenderer.invoke("save-security", security),
    loadSecurity: () => ipcRenderer.invoke("load-security"),
    saveCaptchaSettings: (payload) => ipcRenderer.invoke("captcha-settings-save", payload),
    loadCaptchaSettings: () => ipcRenderer.invoke("captcha-settings-load"),
    saveCaptchaKey: (payload) => ipcRenderer.invoke("captcha-key-save", payload),
    getBuildConfig: () => ipcRenderer.invoke("get-build-config"),
    getAVSecurityStatus: () => ipcRenderer.invoke("get-av-security-status"),
    // Desktop Safety
    desktopSafetyUpdateConfig: (config) => ipcRenderer.invoke("desktop-safety:update-config", config),
    // Trusted Sources (owner/cron bypass security locks)
    getTrustedSources: () => ipcRenderer.invoke("get-trusted-sources"),
    saveTrustedSources: (ts) => ipcRenderer.invoke("save-trusted-sources", ts),
    autoTrustOwner: (channel, userId) => ipcRenderer.invoke("auto-trust-owner", channel, userId),

    // Free-tier Deep Task meter + THE WALL (Launch Bible v2.0 §4/§5)
    // Display-only read endpoints; all quota/pricing decisions stay in main.
    getEntitlementMeter: () => ipcRenderer.invoke("entitlement-get-meter"),
    getEntitlementWall: () => ipcRenderer.invoke("entitlement-get-wall"),
    getEntitlementReferral: () => ipcRenderer.invoke("entitlement-get-referral"),
    // W124 — referral award inbox: the notifier's finished cards finally reach
    // a human. Read + mark-seen only; the gate stays the sole authority.
    getReferralNotifications: (opts) => ipcRenderer.invoke("entitlement-referral-notifications", opts),
    markReferralNotificationsSeen: (ids) => ipcRenderer.invoke("entitlement-referral-notifications-seen", ids),
    // W131 — the held-for-review queue finally has a human path. Without it
    // "we'll review it" (Bible §6) was a promise nothing could keep.
    getReferralReviewQueue: (opts) => ipcRenderer.invoke("entitlement-referral-review-queue", opts),
    resolveReferralReview: (payload) => ipcRenderer.invoke("entitlement-referral-review-resolve", payload),

    // Bible §7 self-promote placements - raw context only, wording stays in
    // the renderer. Without this bridge the banner can never leave its
    // generic fallback, which is exactly the bug W105 fixes.
    getEntitlementNudge: () => ipcRenderer.invoke("entitlement-get-nudge"),
    onEntitlementNudge: (callback) => {
      const ch = "entitlement-nudge";
      ipcRenderer.removeAllListeners(ch);
      ipcRenderer.on(ch, (event, data) => callback(data));
    },
    // Bible §4/§5 — a cap-stopped task is refundable and never silent.
    refundCappedEntitlementTask: (taskKey) => ipcRenderer.invoke("entitlement-refund-capped", taskKey),
    ackEntitlementCapNotice: () => ipcRenderer.invoke("entitlement-ack-cap-notice"),
    // Wall choice (b) — start the one-time 30-day Pro trial.
    startEntitlementTrial: () => ipcRenderer.invoke("entitlement-start-trial"),
    onEntitlementMeter: (callback) => {
      const ch = "entitlement-meter";
      ipcRenderer.removeAllListeners(ch);
      ipcRenderer.on(ch, (event, data) => callback(data));
    },

    // Referral bridge status (W112) — proves to the user that the REFERRER's
    // side of a two-sided referral is recorded / applied / still queued.
    // Read-only + a manual outbox retry. All guards stay in referral-manager.
    getReferralBridgeStatus: () => ipcRenderer.invoke("referral-bridge-status"),
    drainReferralBridge: () => ipcRenderer.invoke("referral-bridge-drain"),

    // W147 - LAZY REGISTRATION funnel (Bible v1.0 Sec.3). Without this bridge
    // signup-funnel.js was unreachable from the running app: it had zero
    // non-test consumers, so the four natural moments could never fire and the
    // account offer never appeared. Policy stays in main; this only relays a
    // trigger name and returns the funnel's own copy verbatim (display-only).
    evaluateSignupOffer: (trigger) => ipcRenderer.invoke("signup-funnel-evaluate", { trigger }),
    declineSignupOffer: () => ipcRenderer.invoke("signup-funnel-decline", {}),
    getSignupFunnelState: () => ipcRenderer.invoke("signup-funnel-state"),
    bindSignupEmail: (payload) => ipcRenderer.invoke("signup-funnel-bind-email", payload),
    markSignupVerified: () => ipcRenderer.invoke("signup-funnel-mark-verified", {}),
    // 14-day login wall (Boss 2026-12-06): after 14 days of real use (counted from
    // the first Deep Task, never from opening the app) we ASK the user to sign in.
    // An ask, never a wall — the verdict is always blocking:false. HQ agents exempt.
    evaluateLoginWall: () => ipcRenderer.invoke("login-wall-evaluate"),
    loginWallLater: () => ipcRenderer.invoke("login-wall-later"),

    // [AME C646] 104-key IPC event/maintenance bridge family (281L) moved byte-verbatim
    // to src/preload-parts/ipc-events.js — spread at original seam preserves key order.
    ...ipcEventsBridge(ipcRenderer),

    // [p29-u005] Browser Sensor panel (scan + targetId-addressed commands)
    ...browserSensorBridge(ipcRenderer),

    // Proactive AI
    saveProactiveSettings: (settings) => ipcRenderer.invoke("proactive-config", { action: "save", config: settings }),
    getProactiveSettings: () => ipcRenderer.invoke("proactive-config", { action: "get" }).then((r) => r.config || {}),
    toggleProactive: (enabled) => ipcRenderer.invoke("proactive-config", { action: "toggle", enabled }),
    addProactiveMonitor: (monitor) => ipcRenderer.invoke("proactive-monitors", { action: "add", monitor }),
    getProactiveMonitors: () =>
      ipcRenderer.invoke("proactive-monitors", { action: "list" }).then((r) => r.monitors || []),
    removeProactiveMonitor: (id) => ipcRenderer.invoke("proactive-monitors", { action: "remove", id }),
    triggerMorningBriefing: () => ipcRenderer.invoke("proactive-morning-briefing"),

    // Proactive AI — Smart Monitor extensions
    getProactiveStatus: () => ipcRenderer.invoke("proactive-status"),
    getRoutineAgentStatus: () => ipcRenderer.invoke("routine-agent-status"),
    toggleProactiveMonitor: (id, active) => ipcRenderer.invoke("proactive-monitors", { action: "toggle", id, active }),
    cleanupExpiredMonitors: () => ipcRenderer.invoke("proactive-monitors", { action: "cleanup" }),

    // Tools

    // Enhanced AI (with fallback)

    // Behavioral Learning

    // Skills/Plugin System
    deleteSkill: (name) => ipcRenderer.invoke("delete-skill", name),
    executeSkill: (name, args) => ipcRenderer.invoke("execute-skill", { name, args }),

    // Knowledge Base
    listKnowledge: () => ipcRenderer.invoke("list-knowledge"),

    // Prompts

    // Backup

    // Headless Mode (Cloud Deployment)

    // Web Dashboard

    // Storage
    browseFolder: () => ipcRenderer.invoke("browse-folder"),

    // PC Access Features
    takeScreenshot: () => ipcRenderer.invoke("take-screenshot"),
    sendScreenshotTelegram: () => ipcRenderer.invoke("send-screenshot-telegram"),
    captureAndSendScreenshot: () => ipcRenderer.invoke("capture-and-send-screenshot"),
    openURL: (url) => ipcRenderer.invoke("open-url", url),
    readFolder: (path) => ipcRenderer.invoke("read-folder", path),
    readFile: (path) => ipcRenderer.invoke("read-file", path),
    // [2026-12-24] binary-safe read (base64) — inline 3D previews need raw bytes;
    // the utf8 readFile above corrupts binary STL/GLB.
    readFileBase64: (path) => ipcRenderer.invoke("read-file-b64", path),
    writeFile: (path, content) => ipcRenderer.invoke("write-file", { path, content }),
    runCommand: (cmd) => ipcRenderer.invoke("run-command", { command: cmd }),
    getClipboard: (format) => ipcRenderer.invoke("clipboard-read", format), // security-gated: checkSecurity("inputControl"); format optional, main defaults to "text"
    setClipboard: (text) => ipcRenderer.invoke("clipboard-write", text), // security-gated

    // Native Fill System (Simple & Reliable)
    nativeOpenURL: (url) => ipcRenderer.invoke("native-open-url", url),
    nativeClipboardGet: () => ipcRenderer.invoke("native-clipboard-get"),
    nativeClipboardSet: (text) => ipcRenderer.invoke("native-clipboard-set", text),

    // Memory
    memorySave: (type, data) => ipcRenderer.invoke("memory-save", { type, data }),
    memoryLoad: (type) => ipcRenderer.invoke("memory-load", type),

    // Supreme Memory V3
    memoryV3: {
      status: () => ipcRenderer.invoke("memory-v3-status"),
      prompt: (message) => ipcRenderer.invoke("memory-v3-prompt", message),
      save: (source, message, response) => ipcRenderer.invoke("memory-v3-save", { source, message, response }),
      search: (query) => ipcRenderer.invoke("memory-v3-search", query),
      searchChat: (query) => ipcRenderer.invoke("memory-v3-search-chat", query),
      recent: (days) => ipcRenderer.invoke("memory-v3-recent", days),
      externalSuggest: (message) => ipcRenderer.invoke("memory-v3-external-suggest", message),
      externalLearn: (skillId) => ipcRenderer.invoke("memory-v3-external-learn", skillId),
    },

    // Skills
    listSkills: () => ipcRenderer.invoke("list-skills"),

    // Headless/Dashboard

    // AI Tools System

    // OAuth2 Connection
    oauth: {
      connect: (service) => ipcRenderer.invoke("oauth.connect", service),
      exchange: (service, code) => ipcRenderer.invoke("oauth.exchange", { service, code }),
      status: () => ipcRenderer.invoke("oauth.status"),
      disconnect: (service) => ipcRenderer.invoke("oauth.disconnect", service),
      refresh: (service) => ipcRenderer.invoke("oauth.refresh", service),
      saveCredentials: (provider, clientId, clientSecret) =>
        ipcRenderer.invoke("oauth.save-credentials", { provider, clientId, clientSecret }),
      checkConfigured: (service) => ipcRenderer.invoke("oauth.check-configured", service),
    },

    getIntegrations: () => ipcRenderer.invoke("get-integrations"),

    // Integration Manager v2
    listIntegrations: () => ipcRenderer.invoke("integration-list"),
    setupIntegration: (id, credentials) => ipcRenderer.invoke("integration-setup", { id, credentials }),
    saveIntegration: (id, state) => ipcRenderer.invoke("integration-save-state", { id, state }),
    testIntegration: (id) => ipcRenderer.invoke("integration-test", id),
    disconnectIntegration: (id) => ipcRenderer.invoke("integration-disconnect", id),
    getIntegrationTools: () => ipcRenderer.invoke("integration-tools"),
    getIntegrationHealthStatus: () => ipcRenderer.invoke("integration-health-status"),
    getIntegrationInfo: (id) => ipcRenderer.invoke("integration-info", id), // [cross-domain] added for Charles C-2 — single connector info lookup

    // (security.status bridge removed — no handler, zero renderer usage)

    // Workspace (Memory Tab — C:\YOY\)
    getDataPath: () => ipcRenderer.invoke("get-data-path"),
    openDataPath: () => ipcRenderer.invoke("open-data-path"),
    openMemoryFolder: () => ipcRenderer.invoke("open-data-path"), // Opens C:\YOY in Explorer

    // Logs & Diagnostics
    openLogFile: () => ipcRenderer.invoke("open-log-file"),
    copyLogs: () => ipcRenderer.invoke("copy-logs"),
    getWorkspaceStats: () => ipcRenderer.invoke("get-workspace-stats"), // Real counts for Memory Pulse
    createProject: (name) => ipcRenderer.invoke("create-project", name), // Create project folder pair
    listProjects: () => ipcRenderer.invoke("list-projects"), // List all projects

    // [AME Cycle 18] kb/emailSync/emailMemory/chat-history/account/billing/
    // softwareControl/appCtrl/ollama moved to src/preload-parts/memory-account.js
    // (byte-verbatim zone, pinned 8be73a24) — spread preserves original key order.
    // === W118 Launch Readiness (admin pre-launch audit, display-only) ===
    launchCheck: {
      run: (payload) => ipcRenderer.invoke("admin-launch-readiness", payload),
    },

    ...memoryAccountBridge(ipcRenderer),

    // === Social sign-in + email one-time link — ONE `account` key, one owner ===
    // W123 added a Facebook-only `account` key here; W148 later added a SECOND
    // `account` key with the same spread, same signInWithFacebook, plus the
    // magic-link + close channels. Object-literal last-wins meant the W123 block
    // never evaluated — 9 lines that read like the live Facebook channel while
    // being unreachable. Merged into the single superset block below.
    // src/preload-parts/memory-account.js stays a BYTE-PINNED zone (sha256 locked
    // by preload-parts-memory-account.test.js); the spread preserves every pinned
    // member and the original key order.
    account: {
      ...(memoryAccountBridge(ipcRenderer).account || {}),
      signInWithFacebook: () => ipcRenderer.invoke("account-facebook-sign-in"),
      sendMagicLink: (payload) => ipcRenderer.invoke("account-send-magic-link", payload),
      verifyMagicLink: (payload) => ipcRenderer.invoke("account-verify-magic-link", payload),
      // U-B1 (2026-11-10): close account = ban + full data retention (edge function)
      closeAccount: () => ipcRenderer.invoke("account-close"),
    },

    // === POPUP-GUARD channel moved OUT of the byte-pinned part (2026-11-10) ===
    // c136e9d2f added openVoiceSetup INSIDE preload-parts/memory-account.js,
    // breaking G1 (byte-verbatim to pin 8be73a24) + G4 (undeclared channel).
    // Repo convention (W123/W148): pinned part stays pristine; additions live
    // in this late-key-wins layer. Spread preserves every part method.
    softwareControl: {
      ...(memoryAccountBridge(ipcRenderer).softwareControl || {}),
      // [POPUP-GUARD c136e9d2f] guarded voice-setup pane opener (Mac Hearing pane)
      openVoiceSetup: () => ipcRenderer.invoke("sc.openVoiceSetup"),
    },

    // === MISSING WIRES — added v1.5.212 fix ===
    // Channel status — maps to existing get-all-channel-statuses handler
    getChannelStatus: () => ipcRenderer.invoke("get-all-channel-statuses"),
    // Load config for a specific channel by name
    loadChannelConfig: (channel) => ipcRenderer.invoke("load-channel-config", channel),
    // Save a startup setting (autoLaunch, minimizeToTray, etc.)
    saveStartupSetting: (setting, enabled) => ipcRenderer.invoke("save-startup-setting", { setting, enabled }),
    // Check if a URL is reachable (used for ComfyUI detection etc.)
    checkUrl: (url) => ipcRenderer.invoke("check-url", url),
    // Get resolved integration capabilities from manager
    getResolvedIntegrationCapabilities: () => ipcRenderer.invoke("get-resolved-integration-capabilities"),

    // HQ build identity (null for standard product builds)
    hqInstanceInfo: () => ipcRenderer.invoke("hq.getInstanceInfo"),

    // devMode — tool approval gate (HQ builds only)
    onToolApprovalRequest: (callback) => {
      ipcRenderer.removeAllListeners("tool-approval-request");
      ipcRenderer.on("tool-approval-request", (_, data) => callback(data));
    },
    respondToolApproval: (requestId, approved, remember) =>
      ipcRenderer.send(`tool-approval-response-${requestId}`, { approved: !!approved, remember: remember || "once" }),
    onBrowserAgentConfirm: (callback) => {
      ipcRenderer.removeAllListeners("browser-agent-confirm");
      ipcRenderer.on("browser-agent-confirm", (_, data) => callback(data));
    },
    respondBrowserAgentConfirm: (requestId, approved) =>
      ipcRenderer.send(`browser-agent-confirm-response-${requestId}`, approved),
    onBrowserAgentCaptcha: (callback) => {
      ipcRenderer.removeAllListeners("browser-agent-captcha");
      ipcRenderer.on("browser-agent-captcha", (_, data) => callback(data));
    },
    respondBrowserAgentCaptcha: (requestId, solved) =>
      ipcRenderer.send(`browser-agent-captcha-response-${requestId}`, solved),
    getBrowserAgentProfile: () => ipcRenderer.invoke("get-browser-agent-profile"),
    saveBrowserAgentProfile: (profile) => ipcRenderer.invoke("save-browser-agent-profile", profile),
    getPriceMonitors: () => ipcRenderer.invoke("get-price-monitors"),
    savePriceMonitors: (monitors) => ipcRenderer.invoke("save-price-monitors", monitors),
    onToolRunning: (callback) => {
      ipcRenderer.removeAllListeners("tool-running");
      ipcRenderer.on("tool-running", (_, data) => callback(data));
    },
    onToolResult: (callback) => {
      ipcRenderer.removeAllListeners("tool-result");
      ipcRenderer.on("tool-result", (_, data) => callback(data));
    },
    getApprovedTools: () => ipcRenderer.invoke("get-approved-tools"),
    saveApprovedTool: (toolName, toolArgs) => ipcRenderer.invoke("save-approved-tool", toolName, toolArgs),
    resetApprovedTools: () => ipcRenderer.invoke("reset-approved-tools"),
    removeApprovedTool: (toolName) => ipcRenderer.invoke("remove-approved-tool", toolName),

    // devMode — version info (always available)
    getVersionInfo: () => ipcRenderer.invoke("get-version"),

    // MCP — Model Context Protocol server management
    mcpListServers: () => ipcRenderer.invoke("mcp-list-servers"),
    mcpCatalog: () => ipcRenderer.invoke("mcp-catalog"),
    mcpAddServer: (config) => ipcRenderer.invoke("mcp-add-server", config),
    mcpRemoveServer: (name) => ipcRenderer.invoke("mcp-remove-server", name),
    mcpStartServer: (id) => ipcRenderer.invoke("mcp-start-server", id),
    mcpStopServer: (id) => ipcRenderer.invoke("mcp-stop-server", id),
    mcpRestartServer: (id) => ipcRenderer.invoke("mcp-restart-server", id),
    mcpToggleServer: (name) => ipcRenderer.invoke("mcp-toggle-server", name),
    mcpSetEnabled: (name, enabled) => ipcRenderer.invoke("mcp-set-enabled", name, enabled),
    // Google Calendar — read-only secret iCal link (no OAuth path)
    calendarSetIcsUrl: (url) => ipcRenderer.invoke("calendar-set-ics-url", url),
    calendarGetIcsUrl: () => ipcRenderer.invoke("calendar-get-ics-url"),
    mcpTestServer: (name) => ipcRenderer.invoke("mcp-test-server", name),
    mcpServerStatus: (id) => ipcRenderer.invoke("mcp-server-status", id),
    mcpServerTools: (id) => ipcRenderer.invoke("mcp-server-tools", id),
    mcpGetTools: () => ipcRenderer.invoke("mcp-get-tools"),
    onMcpEvent: (callback) => {
      ipcRenderer.removeAllListeners("mcp-event");
      ipcRenderer.on("mcp-event", (_, data) => callback(data));
    },

    // Plugin Slot Manager — file-based skill management
    pluginGetSlotInfo: () => ipcRenderer.invoke("plugin-get-slot-info"),
    pluginGetAll: () => ipcRenderer.invoke("plugin-get-all"),
    pluginRegisterSkill: (filePath) => ipcRenderer.invoke("plugin-register-skill", filePath),
    pluginRemoveSkill: (skillId) => ipcRenderer.invoke("plugin-remove-skill", skillId),
    pluginToggleSkill: (skillId, enabled) => ipcRenderer.invoke("plugin-toggle-skill", skillId, enabled),
    pluginContextStats: () => ipcRenderer.invoke("plugin-context-stats"),
    pluginGetSkillCatalog: () => ipcRenderer.invoke("plugin-get-skill-catalog"),
    pluginInstallSkill: (params) => ipcRenderer.invoke("plugin-install-skill", params),
    pluginUpdateSkill: (name) => ipcRenderer.invoke("plugin-update-skill", name),

    // Tool Plugins — MCP-based tool management

    pluginDownloadCommunity: (params) => ipcRenderer.invoke("plugin-download-community", params),
    pluginInstallFromDownload: (name) => ipcRenderer.invoke("plugin-install-from-download", name),
    pluginGetDownloads: () => ipcRenderer.invoke("plugin-get-downloads"),
    pluginUnregister: (serverId) => ipcRenderer.invoke("plugin-unregister", serverId),
    pluginAddLocalTool: (filePath) => ipcRenderer.invoke("plugin-add-local-tool", filePath),
    // Skill Installer — durable UI-visible skill installation (any LLM or user)
    skillInstall: (params) => ipcRenderer.invoke("skill-install", params),
    skillCatalog: () => ipcRenderer.invoke("skill-catalog"),
    skillPackInstall: (packId) => ipcRenderer.invoke("skill-pack-install", { packId }),
    skillRemove: (params) => ipcRenderer.invoke("skill-remove", params),
    skillStatus: (params) => ipcRenderer.invoke("skill-status", params),
    skillDoctor: (params) => ipcRenderer.invoke("skill-doctor", params),
    skillFix: (params) => ipcRenderer.invoke("skill-fix", params),
    skillSeedStarter: (params) => ipcRenderer.invoke("skill-seed-starter", params),
    pluginDeactivateTool: (name) => ipcRenderer.invoke("plugin-deactivate-tool", name),
    pluginRemoveTool: (name) => ipcRenderer.invoke("plugin-remove-tool", name),

    openFileDialog: () => ipcRenderer.invoke("open-file-dialog"),

    // Marketplace — Phase 2
    // Marketplace/community removed — file-based skills only
    // Open Plugin Layer bridge — close-source boundary
    oplScan: () => ipcRenderer.invoke("opl-scan"),
    oplStats: () => ipcRenderer.invoke("opl-stats"),
    oplVerifyBoundary: () => ipcRenderer.invoke("opl-verify-boundary"),
    oplRemovePlugin: (name) => ipcRenderer.invoke("opl-remove-plugin", name),
    oplGetMcpConfigs: () => ipcRenderer.invoke("opl-get-mcp-configs"),
    setApiRegion: (region) => ipcRenderer.invoke("set-api-region", region),

    registry: {
      getAllVisible: () => ipcRenderer.invoke("registry.getAllVisible"),
      refresh: () => ipcRenderer.invoke("registry.refresh"),
      getModelsByProvider: (provider) => ipcRenderer.invoke("registry.getModelsByProvider", provider),
    },

    // Installer bridge removed PR #85 — installs run silently in background via main.js

    // ── AI Email & Calendar Assistant ──────────────────────────
    aiGetSettings: () => ipcRenderer.invoke("ai:get-settings"),
    aiSaveSettings: (s) => ipcRenderer.invoke("ai:save-settings", s),
    // [WAVE 2] multi-account inbox
    emailAccountsList: (includeDisabled) => ipcRenderer.invoke("email-accounts-list", includeDisabled),
    emailAccountsAdd: (acct) => ipcRenderer.invoke("email-accounts-add", acct),
    emailAccountsRemove: (id) => ipcRenderer.invoke("email-accounts-remove", { id }),
    emailAccountsSetEnabled: (id, enabled) => ipcRenderer.invoke("email-accounts-set-enabled", { id, enabled }),
    aiGetActivityLog: (n) => ipcRenderer.invoke("ai:get-activity-log", n),
    aiClearActivityLog: () => ipcRenderer.invoke("ai:get-activity-log", 0), // log with limit 0 = clear intent
    aiGetEmailSummary: (id) => ipcRenderer.invoke("ai:get-email-summary", id),
    aiGetEmailPriorityList: (o) => ipcRenderer.invoke("ai:get-email-summary", o), // same handler
    aiGetCalendarToday: () => ipcRenderer.invoke("ai:get-today-schedule"),
    aiGetCalendarUpcoming: () => ipcRenderer.invoke("ai:get-upcoming-events"),
    aiDraftReply: (id) => ipcRenderer.invoke("ai:draft-reply", id),
    aiDraftNew: (d) => ipcRenderer.invoke("ai:draft-new-email", d),
    aiRefineDraft: (id, f) => ipcRenderer.invoke("ai:refine-draft", { draftId: id, feedback: f }),
    aiSubmitDraft: (id) => ipcRenderer.invoke("ai:submit-draft", id),
    aiApproveDraft: (id) => ipcRenderer.invoke("ai:approve-draft", id),
    aiRejectDraft: (id) => ipcRenderer.invoke("ai:reject-draft", id),
    aiGetQueuedDrafts: () => ipcRenderer.invoke("ai:get-queued-drafts"),
    aiGetDraftStatus: (id) => ipcRenderer.invoke("ai:get-draft", id),
    aiMeetingPrep: (id) => ipcRenderer.invoke("ai:get-meeting-prep", id),
    aiFindFreeSlots: (r) => ipcRenderer.invoke("ai:find-free-slots", r),
    aiCheckConflicts: (e) => ipcRenderer.invoke("ai:check-calendar-conflicts", e),
    aiCreateCalendarEvent: (e) => ipcRenderer.invoke("ai:create-calendar-event", e),
    aiDraftSettings: (s) => ipcRenderer.invoke("ai:save-settings", { draft: s }),
    aiGetDraftSettings: () => ipcRenderer.invoke("ai:get-settings"),
    aiTriggerMorningBriefing: () => ipcRenderer.invoke("ai:trigger-morning-briefing"),

    // === W149 LAUNCH BLOCKER FIX — billing bridge (preload wire was missing) ===
    // Root cause: src/account/billing-ipc-handlers.js registers all 7 channels
    // (billing-get-plans / -checkout / -portal / -sync / -status / -cancel /
    // -resume) and src/ipc/account-system.js DOES call registerBillingHandlers(),
    // so the whole backend was live. But preload never exposed any of them.
    // Consequence on the ONLY screen where a user can pay:
    //   1. pricing-inline.js polled for window.YOY.billing for 5s, then threw a
    //      red "Billing system not available. Please refresh the page."
    //   2. account-billing.js fell through to "Billing portal coming soon".
    // Both are dead ends at the payment step. This block is the missing wire —
    // nothing else changed, no handler logic touched.
    billing: {
      getPlans: () => ipcRenderer.invoke("billing-get-plans"),
      checkout: (priceId) => ipcRenderer.invoke("billing-checkout", priceId),
      openPortal: () => ipcRenderer.invoke("billing-portal"),
      sync: () => ipcRenderer.invoke("billing-sync"),
      getStatus: () => ipcRenderer.invoke("billing-status"),
      cancel: () => ipcRenderer.invoke("billing-cancel"),
      resume: () => ipcRenderer.invoke("billing-resume"),
    },

    // Real-time event channel: main → renderer for draft queued, email sent
    onAiAssistantEvent: (callback) => {
      const sub = (event, data) => callback(data);
      ipcRenderer.on("ai-assistant:event", sub);
      return () => ipcRenderer.removeListener("ai-assistant:event", sub);
    },
  });
} catch (e) {
  console.error("Preload error:", e);
}

// electronAPI bridge — whitelisted channels only (no generic invoke).
// Coding buddy uses: gitAction, readDirTree, readFileForAnalysis.
try {
  const { contextBridge, ipcRenderer, webUtils } = require("electron");
  const _wl = [
    // T2-BS: read-only roster channel (ipc/workspace-handlers.js); missing from this
    // allowlist since team-panel.js landed, so every call silently no-opped (G5).
    // No square brackets in these comments: the guard regex stops at the FIRST
    // closing bracket and would truncate the whole allowlist.
    "list-support-agents",
    "gitAction",
    "readDirTree",
    "readFileForAnalysis",
    "topic:list",
    "topic:create",
    "topic:switch",
    "topic:delete",
    "topic:rename",
    "topic:archive",
    "topic:pin",
    "topic:history",
    "topic:append-turn",
  ];
  contextBridge.exposeInMainWorld("electronAPI", {
    invoke: (channel, ...args) => {
      if (!_wl.includes(channel)) return Promise.reject(new Error("Blocked: " + channel));
      return ipcRenderer.invoke(channel, ...args);
    },
    receive: (channel, callback) => {
      ipcRenderer.on(channel, (_event, data) => callback(data));
    },
  });
} catch (e) {
  console.error("electronAPI bridge error:", e);
}
