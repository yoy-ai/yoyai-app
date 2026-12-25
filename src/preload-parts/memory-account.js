/**
 * YOY preload part — Memory / Knowledge / Account / Billing / AppControl namespaces.
 * Extracted from src/preload.js by AME Cycle 18 (2026-10-18).
 * Zone was BYTE-VERBATIM from pinned commit 8be73a24 until the longfn split
 * (queue row 268, 2026-11-20): the 189-line memoryAccountBridge() body became a
 * ~20-line orchestrator spreading 9 single-owner namespace builders. Every
 * channel line moved verbatim; the contract test re-pinned the body hash in the
 * SAME PR (YOY_PIN_UPDATE, dual hash — see G1 in preload-parts-memory-account.test.js).
 * Contract: src/tests/unit/preload-parts-memory-account.test.js
 * NOTE: this file never touches the electron module — the ipcRenderer handle is injected by preload.js.
 */

// ── Knowledge Base (FileAgent Layer 2 — Memory Tab) ──────────────────────
function _kbBridge(ipcRenderer) {
  return {
    getStatus: () => ipcRenderer.invoke("kb-get-status"),
    scanNow: () => ipcRenderer.invoke("kb-scan-now"),
    cancelScan: () => ipcRenderer.invoke("kb-cancel-scan"),
    pauseScan: () => ipcRenderer.invoke("kb-pause-scan"),
    resumeScan: () => ipcRenderer.invoke("kb-resume-scan"),
    checkCloud: (p) => ipcRenderer.invoke("kb-check-cloud", p),
    openFolder: () => ipcRenderer.invoke("kb-open-folder"),
    addPath: (p) => ipcRenderer.invoke("kb-add-path", p),
    removePath: (p) => ipcRenderer.invoke("kb-remove-path", p),
    browseFolder: () => ipcRenderer.invoke("kb-browse-folder"),
    onProgress: (cb) => ipcRenderer.on("kb-scan-progress", (_, data) => cb(data)),
    offProgress: () => ipcRenderer.removeAllListeners("kb-scan-progress"),
    readThumbnail: (p) => ipcRenderer.invoke("kb-read-thumbnail", p),
    copyToWorks: (paths, folder) => ipcRenderer.invoke("kb-copy-to-works", { paths, folderName: folder }),
    compareFiles: (q, refs) => ipcRenderer.invoke("kb-compare-files", { question: q, fileRefs: refs }),
    openWorks: () => ipcRenderer.invoke("kb-open-works"),
    getSourceDetail: (sourcePath) => ipcRenderer.invoke("kb-get-source-detail", sourcePath),
    scanSource: (sourcePath) => ipcRenderer.invoke("kb-scan-source", sourcePath),
    openSourceFolder: (sourcePath) => ipcRenderer.invoke("kb-open-source-folder", sourcePath),
    onAutoIngest: (cb) => ipcRenderer.on("kb-auto-ingest", (_, data) => cb(data)),
    offAutoIngest: () => ipcRenderer.removeAllListeners("kb-auto-ingest"),
  };
}

// ── Email Knowledge Sync ──────────────────────────────────────────────────
function _emailSyncBridge(ipcRenderer) {
  return {
    start: (opts) => ipcRenderer.invoke("email-sync-start", opts),
    cancel: () => ipcRenderer.invoke("email-sync-cancel"),
    status: () => ipcRenderer.invoke("email-sync-status"),
    count: () => ipcRenderer.invoke("email-sync-count"),
    saveSettings: (s) => ipcRenderer.invoke("email-sync-settings", s),
    getSettings: () => ipcRenderer.invoke("email-sync-get-settings"),
    onProgress: (cb) => ipcRenderer.on("email-sync-progress", (_, data) => cb(data)),
    offProgress: () => ipcRenderer.removeAllListeners("email-sync-progress"),
  };
}

// ── Email Memory (UI-facing wrapper) ─────────────────────────────────────
function _emailMemoryBridge(ipcRenderer) {
  return {
    startSync: (opts) => ipcRenderer.invoke("email-sync-start", opts),
    cancelSync: () => ipcRenderer.invoke("email-sync-cancel"),
    getState: () => ipcRenderer.invoke("email-sync-status"),
    getCount: () => ipcRenderer.invoke("email-sync-count"),
    saveSettings: (s) => ipcRenderer.invoke("email-sync-settings", s),
    getSettings: () => ipcRenderer.invoke("email-sync-get-settings"),
    onProgress: (cb) => ipcRenderer.on("email-sync-progress", (_, data) => cb(data)),
    offProgress: () => ipcRenderer.removeAllListeners("email-sync-progress"),
    oauthStart: () => ipcRenderer.invoke("email-oauth-start"),
    oauthStatus: () => ipcRenderer.invoke("email-oauth-status"),
    oauthDisconnect: () => ipcRenderer.invoke("email-oauth-disconnect"),
    detectProvider: (email) => ipcRenderer.invoke("email-detect-provider", email),
    listProviders: () => ipcRenderer.invoke("email-list-providers"),
    providerSettings: (name) => ipcRenderer.invoke("email-provider-settings", name),
    listFolders: () => ipcRenderer.invoke("email-list-folders"),
    estimateSync: (opts) => ipcRenderer.invoke("email-estimate-sync", opts),
    // Digest (Wave 1)
    getDigestSettings: () => ipcRenderer.invoke("email-digest-get-settings"),
    saveDigestSettings: (s) => ipcRenderer.invoke("email-digest-save-settings", s),
    fireDigestNow: () => ipcRenderer.invoke("email-digest-fire"),
    followupScan: () => ipcRenderer.invoke("email-followup-scan"),
    // Wave 4 — cleanup trio
    cleanupScanUnsubscribes: (opts) => ipcRenderer.invoke("email:cleanup:scanUnsubscribes", opts),
    cleanupExecuteUnsubscribe: (opts) => ipcRenderer.invoke("email:cleanup:executeUnsubscribe", opts),
    cleanupPlanBulkArchive: (opts) => ipcRenderer.invoke("email:cleanup:planBulkArchive", opts),
    cleanupExecuteBulkArchive: (opts) => ipcRenderer.invoke("email:cleanup:executeBulkArchive", opts),
    cleanupSnooze: (opts) => ipcRenderer.invoke("email:cleanup:snooze", opts),
    cleanupUnSnooze: (opts) => ipcRenderer.invoke("email:cleanup:unSnooze", opts),
    cleanupListSnoozed: () => ipcRenderer.invoke("email:cleanup:listSnoozed"),
    // Wave 5: semantic search + VIP
    searchSemantic: (q, opts = {}) => ipcRenderer.invoke("email:search-semantic", { query: q, ...opts }),
    vipAdd: (addr) => ipcRenderer.invoke("email:vip-add", addr),
    vipRemove: (addr) => ipcRenderer.invoke("email:vip-remove", addr),
    vipList: () => ipcRenderer.invoke("email:vip-list"),
    followupDone: (emailId) => ipcRenderer.invoke("email-followup-done", emailId),
    followupSnooze: (emailId, days) => ipcRenderer.invoke("email-followup-snooze", emailId, days),
    // [2026-12-21] Email Memory bridge — the 4 email:memory-* IPC handlers shipped in
    // email-handlers.js (build / summary / search / open-items) but were NEVER exposed on
    // the bridge, so the renderer could not read the long-term index at all (open items =
    // what still needs the user's reply). Declared in POST_PIN_CHANNELS in the same commit.
    memoryBuild: (opts) => ipcRenderer.invoke("email:memory-build", opts),
    memorySummary: (address) => ipcRenderer.invoke("email:memory-summary", address),
    memorySearch: (query, opts) => ipcRenderer.invoke("email:memory-search", query, opts),
    memoryOpenItems: (opts) => ipcRenderer.invoke("email:memory-open-items", opts),
    onDigest: (cb) => ipcRenderer.on("email-digest", (_, data) => cb(data)),
    offDigest: () => ipcRenderer.removeAllListeners("email-digest"),
  };
}

// ============================================
// ACCOUNT SYSTEM (v1.5.80)
// ============================================
function _accountBridge(ipcRenderer) {
  return {
    signUp: (email, password, displayName, country) =>
      ipcRenderer.invoke("account-sign-up", email, password, displayName, country),
    signIn: (email, password) => ipcRenderer.invoke("account-sign-in", email, password),
    signOut: () => ipcRenderer.invoke("account-sign-out"),
    resetPassword: (email) => ipcRenderer.invoke("account-reset-password", email),
    skipLogin: () => ipcRenderer.invoke("account-skip-login"),
    getStatus: () => ipcRenderer.invoke("account-get-status"),
    getTier: () => ipcRenderer.invoke("account-get-tier"),
    hasFeature: (feature) => ipcRenderer.invoke("account-has-feature", feature),
    navigateMain: () => ipcRenderer.invoke("account-navigate-main"),
    navigateLogin: () => ipcRenderer.invoke("account-navigate-login"),
    signUpBeta: (email, password, profileData) =>
      ipcRenderer.invoke("account-sign-up-beta", email, password, profileData),
    submitFeedback: (feedbackData) => ipcRenderer.invoke("account-submit-feedback", feedbackData),
    checkAppConfig: () => ipcRenderer.invoke("account-check-app-config"),
    resendVerification: () => ipcRenderer.invoke("account-resend-verification"),
    signInWithGoogle: () => ipcRenderer.invoke("account-google-sign-in"),
    signInWithApple: () => ipcRenderer.invoke("account-apple-sign-in"),
    signInWithMicrosoft: () => ipcRenderer.invoke("account-microsoft-sign-in"),
    checkActivation: () => ipcRenderer.invoke("account-check-activation"),
    startSession: () => ipcRenderer.invoke("account-start-session"),
    endSession: (sessionId, stats) => ipcRenderer.invoke("account-end-session", sessionId, stats),
    logEvent: (sessionId, eventType, eventData) =>
      ipcRenderer.invoke("account-log-event", sessionId, eventType, eventData),
  };
}

// ============================================
// BILLING SYSTEM (v1.5.80)
// ============================================
function _billingBridge(ipcRenderer) {
  return {
    getPlans: () => ipcRenderer.invoke("billing-get-plans"),
    checkout: (priceId) => ipcRenderer.invoke("billing-checkout", priceId),
    getStatus: () => ipcRenderer.invoke("billing-status"),
    sync: () => ipcRenderer.invoke("billing-sync"),
    openPortal: () => ipcRenderer.invoke("billing-portal"),
    cancel: () => ipcRenderer.invoke("billing-cancel"),
    resume: () => ipcRenderer.invoke("billing-resume"),
  };
}

// === CHARLES v1.6.7 — Software Control ===
function _softwareControlBridge(ipcRenderer) {
  return {
    getConfig: () => ipcRenderer.invoke("sc.getConfig"),
    saveConfig: (cfg) => ipcRenderer.invoke("sc.saveConfig", cfg),
    scan: () => ipcRenderer.invoke("sc.scan"),
    connect: (appId) => ipcRenderer.invoke("sc.connect", appId),
    disconnect: (appId) => ipcRenderer.invoke("sc.disconnect", appId),
    healthCheck: () => ipcRenderer.invoke("sc.healthCheck"),
    execute: (appId, cmd, args) => ipcRenderer.invoke("sc.execute", { appId, cmd, args }),
    checkAccessibility: () => ipcRenderer.invoke("sc.checkAccessibility"),
    openAccessibilitySettings: () => ipcRenderer.invoke("sc.openAccessibilitySettings"),
    // v1.6.9 Permission Wizard
    permissionStatus: () => ipcRenderer.invoke("sc.permissionStatus"),
    permissionOpenPane: (name) => ipcRenderer.invoke("sc.permissionOpenPane", name),
    milestoneProceed: (id) => ipcRenderer.invoke("sc.milestoneProceed", id),
    milestoneCancel: (id) => ipcRenderer.invoke("sc.milestoneCancel", id),
    addTrustedWorkflow: (wf) => ipcRenderer.invoke("sc.addTrustedWorkflow", wf),
    removeTrustedWorkflow: (id) => ipcRenderer.invoke("sc.removeTrustedWorkflow", id),
    getTrustedWorkflows: () => ipcRenderer.invoke("sc.getTrustedWorkflows"),
    onMilestoneRequest: (cb) => {
      ipcRenderer.removeAllListeners("sc.milestoneRequest");
      ipcRenderer.on("sc.milestoneRequest", (e, d) => cb(d));
    },
    onTaskUpdate: (cb) => {
      ipcRenderer.removeAllListeners("sc.taskUpdate");
      ipcRenderer.on("sc.taskUpdate", (e, d) => cb(d));
    },
  };
}

// === AppControl: HarnessGenerator (manual app registration) ===
function _appControlBridge(ipcRenderer) {
  return {
    probeApp: (appName) => ipcRenderer.invoke("appcontrol.probe-app", appName),
    addApp: (appName) => ipcRenderer.invoke("appcontrol.add-app", appName),
    listApps: () => ipcRenderer.invoke("appcontrol.list-apps"),
  };
}

// === YOY App Control ===
function _appCtrlBridge(ipcRenderer) {
  return {
    scan: () => ipcRenderer.invoke("cliany.scan"),
    execute: (harness, args, timeoutMs) => ipcRenderer.invoke("cliany.execute", { harness, args, timeoutMs }),
    executePython: (script, timeoutMs) => ipcRenderer.invoke("cliany.executePython", { script, timeoutMs }),
    writeTempAndRun: (content, ext, harness, argsTemplate, timeoutMs) =>
      ipcRenderer.invoke("cliany.writeTempAndRun", { content, ext, harness, argsTemplate, timeoutMs }),
    getConfig: () => ipcRenderer.invoke("cliany.getConfig"),
    saveConfig: (cfg) => ipcRenderer.invoke("cliany.saveConfig", cfg),
  };
}

// === CHARLES v1.6.7 — Ollama ===
function _ollamaBridge(ipcRenderer) {
  return {
    generate: (model, prompt, system, options) =>
      ipcRenderer.invoke("ollama.generate", { model, prompt, system, options }),
    chat: (model, messages, options) => ipcRenderer.invoke("ollama.chat", { model, messages, options }),
    listModels: () => ipcRenderer.invoke("ollama.listModels"),
    isRunning: () => ipcRenderer.invoke("ollama.isRunning"),
    loadedModels: () => ipcRenderer.invoke("ollama.loadedModels"), // VRAM: what's loaded right now
    unloadAll: () => ipcRenderer.invoke("ollama.unloadAll"), // VRAM: force-release all models
    unloadModel: (model) => ipcRenderer.invoke("ollama.unloadModel", { model }), // VRAM: release one model
    trackUse: () => ipcRenderer.send("ollama.trackUse"), // VRAM: reset idle watchdog timer
  };
}

function memoryAccountBridge(ipcRenderer) {
  return {
    // Knowledge Base (FileAgent Layer 2 — Memory Tab)
    kb: _kbBridge(ipcRenderer),

    // ── Email Knowledge Sync ──────────────────────────────────────────────
    emailSync: _emailSyncBridge(ipcRenderer),

    // ── Email Memory (UI-facing wrapper) ─────────────────────────────────
    emailMemory: _emailMemoryBridge(ipcRenderer),

    // Chat History (Chatroom)
    getChatHistory: () => ipcRenderer.invoke("get-chat-history"),
    clearChatHistory: () => ipcRenderer.invoke("clear-chat-history"),

    // ============================================
    // ACCOUNT SYSTEM (v1.5.80)
    // ============================================
    account: _accountBridge(ipcRenderer),

    // ============================================
    // BILLING SYSTEM (v1.5.80)
    // ============================================
    billing: _billingBridge(ipcRenderer),

    // === CHARLES v1.6.7 — Software Control ===
    softwareControl: _softwareControlBridge(ipcRenderer),

    // === AppControl: HarnessGenerator (manual app registration) ===
    appControl: _appControlBridge(ipcRenderer),

    // === YOY App Control ===
    appCtrl: _appCtrlBridge(ipcRenderer),

    // === CHARLES v1.6.7 — Ollama ===
    ollama: _ollamaBridge(ipcRenderer),
  };
}

module.exports = memoryAccountBridge;
