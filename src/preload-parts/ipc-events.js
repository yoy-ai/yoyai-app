/**
 * YOY preload part — IPC event-listener + maintenance bridge family (104 keys).
 * Extracted from src/preload.js by AME C646 (2026-11-06).
 * Zone content is BYTE-VERBATIM within 15 single-owner family builders (L257
 * split, 2026-11-20): ipcEventsBridge() 285→19 lines via ordered spread; key order preserved.
 * Contract: src/tests/unit/preload-parts-ipc-events.test.js
 * NOTE: this file never touches the electron module — ipcRenderer is injected by preload.js.
 */
const _sttFamily = (ipcRenderer) => ({
  // STT model first-run download progress (20Sep2026)
  onSTTModelDownload: (callback) => {
    ipcRenderer.on("stt:model-download", (_, d) => callback(d));
  },
});

const _streamFamily = (ipcRenderer) => ({
  // Streaming responses
  onStreamChunk: (callback) => {
    ipcRenderer.removeAllListeners("stream-chunk");
    ipcRenderer.on("stream-chunk", (event, data) => callback(data));
  },
  onStreamDone: (callback) => {
    ipcRenderer.removeAllListeners("stream-done");
    ipcRenderer.on("stream-done", (event, data) => callback(data));
  },
  onConfigSaved: (callback) => {
    ipcRenderer.removeAllListeners("config-saved");
    ipcRenderer.on("config-saved", (event, data) => callback(data)); // v1.5.213: refresh model indicator on settings change
  },
  // Charles Aug 30: named bridges for smart-merge + learning-event toasts —
  // renderer used window.YOY.ipcRenderer.on (never exposed, by design) so the
  // listeners silently failed since CSP externalization (558cbe51).
  onSmartMergeNotify: (callback) => {
    ipcRenderer.removeAllListeners("smart-merge-notify");
    ipcRenderer.on("smart-merge-notify", (event, data) => callback(data));
  },
  onLearningEvent: (callback) => {
    ipcRenderer.removeAllListeners("yoy-learning-event");
    ipcRenderer.on("yoy-learning-event", (event, data) => callback(data));
  },
  onStreamThinking: (callback) => {
    ipcRenderer.removeAllListeners("stream-thinking");
    ipcRenderer.on("stream-thinking", (event, data) => callback(data));
  },
  onStreamStep: (callback) => {
    ipcRenderer.removeAllListeners("stream-step");
    ipcRenderer.on("stream-step", (event, data) => callback(data));
  },
  // [P3-87] Channel-parity notices (checkpoints) — desktop sees them too.
  onSystemNotice: (callback) => {
    ipcRenderer.removeAllListeners("system-notice");
    ipcRenderer.on("system-notice", (event, data) => callback(data));
  },
  onRelayProcessingStarted: (callback) => {
    ipcRenderer.removeAllListeners("relay-processing-started");
    ipcRenderer.on("relay-processing-started", (event, data) => callback(data));
  },
  // Renderer readiness signal — tells the main process (relay) that all stream
  // listeners are registered, so it can safely process startup messages that
  // would otherwise stream into a not-yet-listening renderer (empty-bubble bug).
  notifyRendererReady: () => ipcRenderer.send("yoy-renderer-ready"),
  // Stream ACK — renderer confirms it RENDERED a chunk (past the topic-isolation
  // drop guard). Relay uses this to detect a fully-dropped stream and fall back
  // to broadcastToDesktop (desktop chatroom never goes blank).
  notifyStreamAck: (streamId) => ipcRenderer.send("yoy-renderer-stream-ack", { streamId }),
  onToolFileReady: (callback) => {
    ipcRenderer.on("tool-file-ready", (event, data) => callback(data));
  },
  onRichCardReady: (callback) => {
    ipcRenderer.on("rich-card-ready", (event, data) => callback(data));
  },
  // Loop Engine: RefineLoop stream replacement + status
  onStreamReplace: (callback) => {
    ipcRenderer.removeAllListeners("stream-replace");
    ipcRenderer.on("stream-replace", (event, data) => callback(data));
  },
  onRefineStatus: (callback) => {
    ipcRenderer.removeAllListeners("refine-status");
    ipcRenderer.on("refine-status", (event, data) => callback(data));
  },
});

const _personalityFamily = (ipcRenderer) => ({
  // Personality
  savePersonality: (personality) => ipcRenderer.invoke("save-personality", personality),
  loadPersonality: () => ipcRenderer.invoke("load-personality"),
  saveSettings: (settings) => ipcRenderer.invoke("save-personality", settings.personality),
  loadSettings: () => ipcRenderer.invoke("load-personality"),
});

const _skillsFamily = (ipcRenderer) => ({
  // Skills
  saveSkills: (skills) => ipcRenderer.invoke("save-skills", skills),
  loadSkills: () => ipcRenderer.invoke("load-skills"),
});

const _memoryIndexFamily = (ipcRenderer) => ({
  // Memory Index (Supreme Memory v2)
  getMemoryIndex: () => ipcRenderer.invoke("get-memory-index"),
  clearMemory: () => ipcRenderer.invoke("clear-memory"),
  optimizeMemory: () => ipcRenderer.invoke("optimize-memory"),
});

const _projectsFamily = (ipcRenderer) => ({
  // Projects
  saveProjectMemory: (name, data) => ipcRenderer.invoke("save-project-memory", { projectName: name, data }),
});

const _knowledgeFamily = (ipcRenderer) => ({
  // Knowledge Base

  // Import
  importOpenClawMemory: () => ipcRenderer.invoke("import-openclaw-memory"),

  importChatGPTMemory: () => ipcRenderer.invoke("import-chatgpt-memory"),
  importClaudeMemory: () => ipcRenderer.invoke("import-claude-memory"),
  importGeminiMemory: () => ipcRenderer.invoke("import-gemini-memory"),
  importGrokMemory: () => ipcRenderer.invoke("import-grok-memory"),
  importGenericMemory: () => ipcRenderer.invoke("import-generic-memory"),
  importMemoryPaste: (text, source, dryRun) => ipcRenderer.invoke("import-memory-paste", { text, source, dryRun }),
  getMemoryStats: () => ipcRenderer.invoke("memory-stats"),
  // Backup & Restore
  setDataPath: (path) => ipcRenderer.invoke("set-data-path", path),
  createBackup: (opts) => ipcRenderer.invoke("create-backup", opts),
  restoreBackup: (opts) => ipcRenderer.invoke("restore-backup", opts),
  getBackupStatus: () => ipcRenderer.invoke("get-backup-status"),
});

const _subscriptionFamily = (ipcRenderer) => ({
  // Subscription

  // Updates
  getVersion: () => ipcRenderer.invoke("get-version"),
  getAIStatus: () => ipcRenderer.invoke("get-ai-status"),
  setAIEnabled: (enabled, password) => ipcRenderer.invoke("set-ai-enabled", { enabled, password }),
  // AI Engine v1.0 — Health, Cost, Failover, Test All Keys
  aiEngineHealth: () => ipcRenderer.invoke("ai-engine-health"),
  aiEngineCost: () => ipcRenderer.invoke("ai-engine-cost"),
  aiEngineTestKeys: () => ipcRenderer.invoke("ai-engine-test-keys"),
  aiEngineResetStats: () => ipcRenderer.invoke("ai-engine-reset-stats"),
  onAiEngineEvent: (callback) => {
    ipcRenderer.removeAllListeners("ai-engine-event");
    ipcRenderer.on("ai-engine-event", (event, data) => callback(data));
  },
});

const _yoyLinkFamily = (ipcRenderer) => ({
  // YOY Chat Link
  yoyLinkStatus: () => ipcRenderer.invoke("yoy-link-status"),
  yoyLinkRegenerate: () => ipcRenderer.invoke("yoy-link-regenerate"),
  yoyLinkQrData: () => ipcRenderer.invoke("yoy-link-qr-data"),
  yoyLinkDisconnectDevice: (deviceId) => ipcRenderer.invoke("yoy-link-disconnect-device", deviceId),
  // yoyLinkForceRegister removed — bypassed e2e gate (security bug)
  yoyLinkGenerateInvite: () => ipcRenderer.invoke("yoy-link-generate-invite"),
  yoyLinkRemoveDevice: (deviceId) => ipcRenderer.invoke("yoy-link-remove-device", deviceId),
  yoyLinkGetDevices: () => ipcRenderer.invoke("yoy-link-get-devices"),
  yoyLinkRevokeInvites: () => ipcRenderer.invoke("yoy-link-revoke-invites"),
  onYoyLinkStatus: (callback) => {
    ipcRenderer.removeAllListeners("yoy-link-status");
    ipcRenderer.on("yoy-link-status", (event, data) => callback(data));
  },
});

const _qaMediaFamily = (ipcRenderer) => ({
  gatewayHealth: () => ipcRenderer.invoke("gateway-health"),
  qaModeStatus: () => ipcRenderer.invoke("qa-mode-status"),
  qaLogEvent: (eventType, payload = {}, meta = {}) => ipcRenderer.invoke("qa-log-event", { eventType, payload, meta }),
  qaGetRunContext: () => ipcRenderer.invoke("qa-get-run-context"),
  qaGetRuntimeWiring: () => ipcRenderer.invoke("qa-get-runtime-wiring"),
  qaSelfChatRun: (payload) => ipcRenderer.invoke("qa-self-chat-run", payload),
  qaMemoryBehavioralRun: (payload) => ipcRenderer.invoke("qa-memory-behavioral-run", payload),
  mediaNormalize: (payload) => ipcRenderer.invoke("media-normalize", payload),
  ingestFolder: (payload) => ipcRenderer.invoke("attachments:ingestFolder", payload),
  onFolderIngestProgress: (callback) => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on("attachments:folder-ingest-progress", listener);
    return () => ipcRenderer.removeListener("attachments:folder-ingest-progress", listener);
  },
});

const _windowUpdateFamily = (ipcRenderer) => ({
  // Window Controls
  minimizeWindow: () => ipcRenderer.invoke("window-minimize"),
  maximizeWindow: () => ipcRenderer.invoke("window-maximize"),
  closeWindow: () => ipcRenderer.invoke("window-close"),
  reloadApp: () => ipcRenderer.invoke("reload-app"),
  setAutoStart: (enabled) => ipcRenderer.invoke("set-auto-start", enabled),

  // Updates
  checkForUpdates: () => ipcRenderer.invoke("check-for-updates"),
  downloadUpdate: () => ipcRenderer.invoke("download-update"),
  installUpdate: () => ipcRenderer.invoke("install-update"),

  getAppVersion: () => ipcRenderer.invoke("get-app-version"), // Update events
  onUpdateAvailable: (callback) => {
    ipcRenderer.removeAllListeners("update-available");
    ipcRenderer.on("update-available", (e, info) => callback(info));
  },
  onUpdateProgress: (callback) => {
    ipcRenderer.removeAllListeners("update-progress");
    ipcRenderer.on("update-progress", (e, progress) => callback(progress));
  },
  onUpdateDownloaded: (callback) => {
    ipcRenderer.removeAllListeners("update-downloaded");
    ipcRenderer.on("update-downloaded", (e, info) => callback(info));
  },
  // [1955-audit] The 4th link: main emits update-error, the banner renders it.
  // Without this the error path stopped at a main-process log line.
  onUpdateError: (callback) => {
    ipcRenderer.removeAllListeners("update-error");
    ipcRenderer.on("update-error", (e, info) => callback(info));
  },
  onLocalAiSetup: (callback) => {
    ipcRenderer.removeAllListeners("local-ai-setup-progress");
    ipcRenderer.on("local-ai-setup-progress", (e, data) => callback(data));
  },
  submitCrashReport: (crashData) => ipcRenderer.invoke("submit-crash-report", crashData),
  onMLXProgress: (callback) => {
    ipcRenderer.removeAllListeners("mlx-progress");
    ipcRenderer.on("mlx-progress", (e, data) => callback(data));
  },
  onOllamaPullProgress: (callback) => {
    ipcRenderer.removeAllListeners("ollama-pull-progress");
    ipcRenderer.on("ollama-pull-progress", (e, data) => callback(data));
  },
  triggerLocalAiSetup: () => ipcRenderer.invoke("trigger-local-ai-setup"),
});

const _safetyEventsFamily = (ipcRenderer) => ({
  // Desktop Safety events
  onAutomationSafetyPaused: (callback) => {
    ipcRenderer.removeAllListeners("automation-safety-paused");
    ipcRenderer.on("automation-safety-paused", (_event, data) => callback(data));
  },
  onAutomationSafetyResumed: (callback) => {
    ipcRenderer.removeAllListeners("automation-safety-resumed");
    ipcRenderer.on("automation-safety-resumed", (_event, data) => callback(data));
  },
  onAutomationSafetyAborted: (callback) => {
    ipcRenderer.removeAllListeners("automation-safety-aborted");
    ipcRenderer.on("automation-safety-aborted", (_event, data) => callback(data));
  },
  // Events
  onNewChat: (callback) => {
    ipcRenderer.removeAllListeners("new-chat");
    ipcRenderer.on("new-chat", (_event, data) => callback(data));
  },
});

const _betaFeedbackFamily = (ipcRenderer) => ({
  // [2026-11-22 08:58] The auto-loop progress card and its abort channel left with the "auto <task>" surface:
  // the renderer that consumed autoloop-progress was autoloop-ui.js, which is deleted in the same commit, and an
  // IPC channel nobody listens to is an invitation for the next feature to assume a loop engine owns the chat.
  // Beta feedback stays — different feature that merely shared this bag.

  // Beta feedback — quick report overlay
  onBetaReport: (callback) => {
    ipcRenderer.removeAllListeners("open-beta-report");
    ipcRenderer.on("open-beta-report", (_event, data) => callback(data));
  },
  submitBetaReport: (report) => ipcRenderer.invoke("beta:submit", report),
  getBetaStats: () => ipcRenderer.invoke("beta:stats"),
  // Local diagnostics export — main handler existed (beta-feedback-ipc-handlers.js)
  // but had no preload wrapper: first-time users could never trigger it (row 259).
  diagnosticsExportLocal: (opts = {}) => ipcRenderer.invoke("diagnostics:export-local", opts),

  onSettingsFromPhone: (callback) => {
    ipcRenderer.removeAllListeners("settings-from-phone");
    ipcRenderer.on("settings-from-phone", (_event, data) => callback(data));
  },
  getLastUsage: () => ipcRenderer.invoke("get-last-usage"), // Wave 2: token usage badge
});

const _cliToolsFamily = (ipcRenderer) => ({
  // ── Components — user-installed third-party tools (Settings → Components)
  // Nothing is bundled in the installer; the user installs from the official
  // publisher, and only their button press performs network I/O.
  components: {
    list: () => ipcRenderer.invoke("components.list"),
    install: (id) => ipcRenderer.invoke("components.install", { id }),
    verify: (id) => ipcRenderer.invoke("components.verify", { id }),
    repair: (id) => ipcRenderer.invoke("components.repair", { id }),
    remove: (id) => ipcRenderer.invoke("components.remove", { id }),
    missingMessage: (id) => ipcRenderer.invoke("components.missingMessage", { id }),
    installDir: () => ipcRenderer.invoke("components.installDir"),
    onInstallProgress: (cb) => {
      ipcRenderer.removeAllListeners("components.installProgress");
      ipcRenderer.on("components.installProgress", (_e, p) => cb(p));
    },
  },

  // ── FFmpeg — built-in media processing (CLI-first, 100% local) ─────────
  ffmpeg: {
    info: () => ipcRenderer.invoke("ffmpeg.info"),
    compress: (o) => ipcRenderer.invoke("ffmpeg.compress", o),
    extractAudio: (o) => ipcRenderer.invoke("ffmpeg.extractAudio", o),
    thumbnail: (o) => ipcRenderer.invoke("ffmpeg.thumbnail", o),
    trim: (o) => ipcRenderer.invoke("ffmpeg.trim", o),
    convert: (o) => ipcRenderer.invoke("ffmpeg.convert", o),
    optInInstall: () => ipcRenderer.invoke("ffmpeg.optInInstall"), // free engine, official download
    invalidate: () => ipcRenderer.invoke("ffmpeg.invalidate"), // rescan after user installs
  },

  // ── NotebookLM — CLI-first (notebooklm-py, Google account auth) ────────
  notebookLM: {
    status: () => ipcRenderer.invoke("notebooklm.status"),
    execute: (args) => ipcRenderer.invoke("notebooklm.execute", { args }),
  },

  // ── GWS CLI — Google Workspace CLI-first (gws auth setup once) ─────────
  gws: {
    status: () => ipcRenderer.invoke("gws.status"),
    execute: (args) => ipcRenderer.invoke("gws.execute", { args }),
    authStatus: () => ipcRenderer.invoke("gws.authStatus"),
  },
});

const _oauthSchedulerFamily = (ipcRenderer) => ({
  onOAuthCallback: (callback) => {
    ipcRenderer.removeAllListeners("oauth-callback");
    ipcRenderer.on("oauth-callback", (_event, data) => callback(data));
  },
  onOpenSettings: (callback) => {
    ipcRenderer.removeAllListeners("open-settings");
    ipcRenderer.on("open-settings", callback);
  },

  // Enhanced Features
  // Memory
  memorySearch: (query) => ipcRenderer.invoke("search-memories", { query }),

  // Enhanced Memory v2.1
  injectSmartContext: (message, tags) => ipcRenderer.invoke("inject-smart-context", { message, tags }),
  tagConversation: (filename, tags) => ipcRenderer.invoke("tag-conversation", { filename, tags }),

  // Scheduler
  scheduleTask: (name, intervalMs) => ipcRenderer.invoke("schedule-task", { name, intervalMs }),
  unscheduleTask: (jobId) => ipcRenderer.invoke("unschedule-task", { jobId }),
  listScheduledTasks: () => ipcRenderer.invoke("list-scheduled-tasks"),
  onScheduledTask: (callback) => {
    ipcRenderer.removeAllListeners("scheduled-task");
    ipcRenderer.on("scheduled-task", (e, data) => callback(data));
  },
  // v1.6.6: Real-time voice toggle from relay (/voice on|off via Telegram)
  onVoiceToggle: (callback) => {
    ipcRenderer.removeAllListeners("voice-toggle");
    ipcRenderer.on("voice-toggle", (e, data) => callback(data));
  },
});

function ipcEventsBridge(ipcRenderer) {
  return {
    ..._sttFamily(ipcRenderer),
    ..._streamFamily(ipcRenderer),
    ..._personalityFamily(ipcRenderer),
    ..._skillsFamily(ipcRenderer),
    ..._memoryIndexFamily(ipcRenderer),
    ..._projectsFamily(ipcRenderer),
    ..._knowledgeFamily(ipcRenderer),
    ..._subscriptionFamily(ipcRenderer),
    ..._yoyLinkFamily(ipcRenderer),
    ..._qaMediaFamily(ipcRenderer),
    ..._windowUpdateFamily(ipcRenderer),
    ..._safetyEventsFamily(ipcRenderer),
    ..._betaFeedbackFamily(ipcRenderer),
    ..._cliToolsFamily(ipcRenderer),
    ..._oauthSchedulerFamily(ipcRenderer),
  };
}

module.exports = ipcEventsBridge;
