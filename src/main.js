/**
 * YOY - AI Agent
 * Startup Log Cleanup Release
 */

const {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  session,
  globalShortcut,
  Notification,
  safeStorage,
  systemPreferences,
  shell,
} = require("electron");
const { performAPIRequest } = require("./api-request");
// AME C224 (cluster-R knife-B): chatroom relay/handler live state — 18 lets moved to src/main/chatroom-relay-state.js
const relayState = require("./main/chatroom-relay-state");

// [W329 2026-11-06] Screen-off resilience - Boss report: with the Mac display
// off/asleep the Chat Link WS died (phone went red), reconnecting only after
// the screen woke. Root cause: no powerSaveBlocker and no backgrounding
// switches anywhere in src/ (grep-verified), so macOS App Nap / Chromium
// throttling stalls our ping timers while the window is occluded. Switches
// must be appended before app ready - this is the earliest safe point.
try {
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
  app.commandLine.appendSwitch("disable-background-timer-throttling");
  // [W329b] display-sleep marks windows occluded -> Chromium occlusion-backgrounding
  // also throttles timers; this switch is the third leg of the same fix
  app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
} catch (e) {
  /* non-fatal: switches unavailable in this build */
}

const YOY_RELEASE_VERSION = (() => {
  try {
    return require("../package.json").version;
  } catch (_) {
    return "1.5.212";
  }
})();
const path = require("path");
const os = require("os");
// [2026-10-13 fix] IPv6-blackhole resilience: when the local network loses IPv6
// (common on home/CAFE/mobile links) Node's undici fetch dials the dead AAAA
// record and Telegram long-polling dies with `fetch failed`/ETIMEDOUT while
// curl (happy-eyeballs) still works. Force IPv4-first resolution + happy
// eyeballs for the whole main process. No-ops when IPv6 is healthy AND when
// the platform lacks the APIs (guarded, no throw paths).
try {
  require("dns").setDefaultResultOrder("ipv4first");
} catch (e) {
  console.warn("[BOOT] dns ipv4first skipped:", e && e.message ? e.message : String(e));
}
try {
  require("net").setDefaultAutoSelectFamily?.(true);
} catch (e) {
  console.warn("[BOOT] net autoSelectFamily skipped:", e && e.message ? e.message : String(e));
}
// [P3-68 2026-10-29] Duplicate-generation guard: if a stale prior generation of
// THIS agent still holds our --remote-debugging-port (auto-restart relaunch raced
// its own exit under swap pressure — Mini2 stacked 2-3 generations per push day,
// 35 embedder children / ~45GB before detection), kill it before we continue.
// Fail-open by design (a guard bug must never brick booting).
// [P3-148 2026-11-01] The verdict is kept reachable (never awaited here — boot must
// not block on it): when the guard retires a stale generation, Chromium's DevTools
// bind on that same port has ALREADY failed and is never retried, so
// src/main/cdp-bind-recovery.js needs the verdict to relaunch once instead of
// running blind (CDP 000) until a human kickstarts.
let _dupGuardPromise;
try {
  _dupGuardPromise = require("./main/duplicate-main-guard")
    .guardDuplicateMain(process.argv, (m) => console.log(m))
    .catch((e) => {
      console.warn(`[DupMainGuard] guard failed (fail-open): ${e && e.message}`);
      return null;
    });
} catch (e) {
  console.warn(`[DupMainGuard] guard wiring failed (fail-open): ${e && e.message}`);
  _dupGuardPromise = Promise.resolve(null);
}

// [2026-11-21 13:42 Boss directive] Turning YOY off must leave NOTHING behind — see main/orphan-sweep.js. Invoked from
// the crash-guard zone (already required by main.js) so main.js does not grow: r126/r127/r130/r131 pin its geometry and
// startup wiring belongs in a band, not in the orchestrator.

const { getPath, getDataDir } = require("./runtime/paths"); // canonical path map
const packAware = require("./runtime/pack-aware"); // pack-safe paths for Python workers (ASAR-proof)
const fs = require("fs");
const https = require("https");
const { normalizeIncomingDataUri } = require("./media/media-normalizer");
require("./ipc/attachment-folder-handlers"); // 📁 folder attachments — ingest to workspace/input
const { fileAgent } = require("./runtime/file-agent"); // FileAgent singleton (knowledge base)
const { cleanupOldMedia } = require("./media/media-store");
// [v1.5.214] REMOVED: ModelCapabilityRegistry — ACO V2 is single source of truth
const { classifyProviderModel } = require("./ai/model-classifier");
const modelProbe = require("./ai/model-probe"); // auto capability discovery (context window, vision, tools)
// [REMOVED] tool-capability-registry — dead code, never called at runtime
const { MLXBridge, IS_APPLE_SILICON } = require("./runtime/mlx-bridge");
const { gmailSync } = require("./email/gmail-sync"); // Email sync for Knowledge Base
const { GmailOAuth } = require("./email/gmail-oauth");
const InstructionEngine = require("./runtime/instruction-engine");
const { nerveBus } = require("./chatroom/nerve-bus"); // Phase 2: nerve system for main process
const gmailOAuth = new GmailOAuth();
const oauth = require("./integrations/oauth");
const { detectProvider, listProviders, getProviderSettings } = require("./email/provider-detect");

// ─── HQ BUILD CONFIG ────
// Standard product: HQ_CONFIG null — zero behaviour change, zero HQ code active. HQ builds
// (YOY-Alex, YOY-Brian): set YOY_BUILD_CONFIG=<config file path>. Product codebase is never
// modified to accommodate HQ tooling.
let HQ_CONFIG = null;
// [2026-11-01] Parse moved to main/hq-config-loader.js: strips UTF-8 BOM
// (PowerShell edit class) and FAILS LOUD on unreadable/invalid config —
// the old silent null-fallback made a misconfigured HQ build run on the
// STANDARD data root (C:\YOY class incident 2026-11-01). Standard product
// (no env var) is unchanged.
HQ_CONFIG = require("./main/hq-config-loader").loadHqConfig(process.env.YOY_BUILD_CONFIG);
if (HQ_CONFIG) {
  console.log(`[HQ] Build config loaded: ${HQ_CONFIG.displayName} (${HQ_CONFIG.instanceLock})`);
  console.log(`[HQ] Data root: ${HQ_CONFIG.dataRoot}`);
  try {
    const mainLogSink = require("./main/log-sink");
    const sinkDataDir =
      typeof HQ_CONFIG !== "undefined" && HQ_CONFIG && HQ_CONFIG.dataRoot
        ? HQ_CONFIG.dataRoot
        : process.env.YOY_DATA_DIR || process.env.YOY_DATA_ROOT || path.join(require("os").homedir(), "YOY");
    mainLogSink.init(sinkDataDir);
  } catch (_sinkErr) {
    /* logging must never break boot */ console.warn(
      "[BOOT] log-sink init skipped:",
      _sinkErr && _sinkErr.message ? _sinkErr.message : String(_sinkErr),
    );
  }
}

// CRITICAL: Set app name + userData path BEFORE any getPath() calls or app.ready
// Without this, userData goes to %APPDATA%/Electron/ instead of %APPDATA%/yoyai/
// HQ builds use their own instanceLock + explicit setPath so ALL getPath('userData')
// calls return the correct isolated data root - not just DATA_DIR overrides.
app.setName(HQ_CONFIG ? HQ_CONFIG.instanceLock : "YOY AI");

// [Brand rename 08Nov2026, revised to "YOY AI" with a space]: rescue any existing macOS userData
// folder first so no install boots into an empty data root (see the module header).
require("./main/brand-userdata-migration")(app, HQ_CONFIG);

// Windows app identity + macOS dock icon now live in the boot-appearance band (launch-backlog row 63: main.js geometry
// ratchet). Behaviour unchanged, including the headless no-throw guarantees.
require("./main/boot-appearance").applyBootAppearance({ app, HQ_CONFIG });
if (HQ_CONFIG?.dataRoot) {
  // HQ build: use isolated data root (C:\YOY-Alex\, ~/YOY-Charles\, etc.)
  app.setPath("userData", HQ_CONFIG.dataRoot);
  // CRITICAL: Set YOY_DATA_ROOT for per-agent DCI isolation + HQ enterprise gating.
  // Every agent (David/Brian/Eric) reads its OWN dci-memory, and the shared KB
  // enterprise gate below uses this presence as the HQ signal.
  process.env.YOY_DATA_ROOT = HQ_CONFIG.dataRoot;
  console.log(`[HQ] userData path set to: ${HQ_CONFIG.dataRoot}`);
  console.log(`[HQ] YOY_DATA_ROOT set to: ${process.env.YOY_DATA_ROOT}`);
} else if (process.platform === "win32") {
  // Standard product on Windows: move userData from %APPDATA%\yoyai\ → C:\YOY\
  // Everything visible and backupable in one place. No hidden AppData folders.
  app.setPath("userData", "C:\\YOY");
}

// ====================

// SUPREME MEMORY V3 - Import
// ====================
let memorySystem = null;
let agentRuntime = null;
let mcpManager = null; // [FIX 2026-09-15] hoisted — was assigned as an implicit global at app-ready

// ====================
// INTEGRATION MANAGER - Import
// ====================
let integrationManager = null;

// ====================
// ACCOUNT & BILLING - Import
// ====================
// Account system extracted to ./ipc/account-system.js (AME C160) — state read back after boot
let betaFeedback = null;
let feedbackRouter = null; // Beta feedback pipeline — bug/suggestion reporting
const mlxBridge = IS_APPLE_SILICON ? new MLXBridge() : null; // Apple Silicon only

// [AME C532] Electron boot config band extracted verbatim -> src/main/electron-config-boot.js
// (factory DI: app/path/config; zero host state — C530 zero-rewrite class). Was L168-186 @ 5bc8eb696.
require("./main/electron-config-boot").applyElectronConfig({ app, path, config: HQ_CONFIG });

// ====================
// SECURITY - Show all Electron security warnings (do NOT suppress)
// ====================
// REMOVED: ELECTRON_DISABLE_SECURITY_WARNINGS — hiding security warnings masks real issues

// [AME C213] Second-instance handler + instance-lock wiring extracted → src/main/instance-boot.js
// (factory DI: getMainWindow/getToolExecutor live accessors for late-declared host state;
//  C212 prepared, C213 executed — crash-proof handoff per C169r)
const { gotTheLock, releaseInstanceLock } = require("./main/instance-boot").createInstanceBoot({
  app,
  config: HQ_CONFIG,
  getMainWindow: () => mainWindow,
  getToolExecutor: () => toolExecutor,
});
// Release lock on clean exit — only delete if it's OUR lock [AME C168 → module]
process.on("exit", releaseInstanceLock);

// Defer path setup until app is ready
let DATA_DIR, CONFIG_FILE, MEMORY_DIR;
// WORKSPACE_DIR - each instance owns its own root. Fully visible and backupable.
// Standard product (Windows): C:\YOY\
// Standard product (Mac/other): ~/YOY/
// HQ builds: their own dataRoot (C:\YOY-Alex\, ~/YOY-Charles\, etc.)
const WORKSPACE_DIR = HQ_CONFIG?.dataRoot
  ? HQ_CONFIG.dataRoot
  : process.platform === "win32"
    ? "C:\\YOY"
    : path.join(require("os").homedir(), "YOY");
const QA_MODE = process.argv.includes("--qa-mode") || process.env.YOY_QA_MODE === "1";
let telemetry = null;

// [AME C209] migrateAppDataIfNeeded + initWorkspace extracted → src/main/boot-workspace.js
// (factory DI; C210 extracted initTelemetry + auto-updater → src/main/boot-telemetry.js)
const { migrateAppDataIfNeeded, initWorkspace } = require("./main/boot-workspace")({
  getHqConfig: () => HQ_CONFIG,
  fs,
  path,
  getDataDir: () => DATA_DIR,
});

// [AME C210] initTelemetry + auto-updater wiring extracted → src/main/boot-telemetry.js
// (factory DI; host keeps `telemetry`/`autoUpdater`/`dualUpdater` live bindings —
//  module syncs telemetry back via setTelemetry on BOTH paths; initTelemetry ref
//  passed to whenready-boot-config unchanged)
let autoUpdater = null;
const { initTelemetry, dualUpdater, autoUpdaterRef } = require("./main/boot-telemetry")({
  DATA_DIR,
  YOY_RELEASE_VERSION,
  QA_MODE,
  app,
  setTelemetry: (t) => {
    telemetry = t;
  },
});
autoUpdater = autoUpdaterRef();

let mainWindow = null;

// ====================
// GLOBAL ERROR HANDLERS — Stability
// LOG ONLY — never app.exit(). Old version killed the process on any error (Brian deaths).
// Now: log to crash.log + console, keep process alive for recovery.
// ====================
// [AME C214R] Crash-log writer extracted → src/main/crash-zone.js (re-entry guard + 50MB rotation
// now live inside the factory; DATA_DIR late-bound getter — assigned later in boot by setupPaths()).
// Registrations + _isBenignCrashError stay here: shared-benign-predicate/benign-filter tests pin them.
const { writeCrashLog: _writeCrashLog } = require("./main/crash-zone").createCrashZone({
  get DATA_DIR() {
    return DATA_DIR;
  },
});

// ── Crash handlers: clean up child processes + save data before dying ────
// On hard crash (uncaught exception), kill all spawned workers to prevent orphans.
/**
 * W56: single source of truth for "benign crash" classification.
 *
 * There are TWO process.on("uncaughtException") registrations in this file
 * (L~1010 and L~5346) and Node runs BOTH, in registration order. Before this
 * helper the two handlers carried different filters: the SECOND one knew about
 * benign I/O noise, but the FIRST one ran _cleanupAllChildProcesses() before
 * the second could return — SIGTERM/SIGKILLing Kokoro + PyWorker (and deleting
 * their pid files) over a routine EPIPE, then filing a fake HQ crash report.
 * Voice synthesis dying mid-sentence looked like a random bug.
 *
 * One predicate, used by both handlers, is the only way these lists cannot
 * silently drift apart again.
 */
function _isBenignCrashError(error) {
  if (!error) return false;
  // Transport noise: piped stdout closed / worker socket dropped.
  if (error.code === "EIO" || error.code === "EPIPE" || error.code === "ECONNRESET") return true;
  // Junk-path stat probe (killed the app 5x on 2026-09-17/18): V8 async stat
  // drops frames, so class-level survival is the only reliable elimination.
  if (error.code === "ENOENT" && /^ENOENT: no such file or directory, stat /.test(String(error.message || ""))) {
    return true;
  }
  return false;
}

process.on("uncaughtException", (error) => {
  // W56: benign noise must NOT kill workers or file an HQ issue. This check is
  // deliberately FIRST — it runs before _writeCrashLog/_cleanupAllChildProcesses.
  if (_isBenignCrashError(error)) return;
  _writeCrashLog("CRASH", `${error.message}\n${error.stack}`);
  console.error("[CRASH] Uncaught exception:", error.message);
  // Kill all child processes to prevent orphans
  try {
    _cleanupAllChildProcesses();
  } catch (e) {
    console.error("[CRASH] child-process cleanup failed:", e && e.message ? e.message : String(e));
  }
  // Save chat history if possible
  try {
    if (relayState.chatroomRelay) relayState.chatroomRelay.saveHistory();
  } catch (e) {
    console.error("[CRASH] chat history save failed:", e && e.message ? e.message : String(e));
  }
  // Feedback pipeline: genuine internal failure → ask user → HQ
  try {
    if (feedbackRouter) feedbackRouter.reportPotentialIssue(`uncaughtException: ${error.message}`, { module: "main" });
  } catch (e) {
    console.error("[CRASH] feedback report failed:", e && e.message ? e.message : String(e));
  }
});

process.on("unhandledRejection", (reason, promise) => {
  // W55: benign transport errors must NOT trigger a full child-process killstorm.
  // Before this guard, an EPIPE/EIO/ECONNRESET rejection (routine when a piped
  // stdout or a worker socket closes) ran _cleanupAllChildProcesses() below and
  // SIGTERM+SIGKILLed Kokoro/PyWorker mid-task, then filed an HQ issue.
  if (reason && (reason.code === "EIO" || reason.code === "EPIPE" || reason.code === "ECONNRESET")) {
    return;
  }
  _writeCrashLog("UNHANDLED", `${reason}`);
  console.error("[CRASH] Unhandled rejection:", reason);
  // Kill all child processes to prevent orphans
  try {
    _cleanupAllChildProcesses();
  } catch (e) {
    console.error("[CRASH] child-process cleanup failed:", e && e.message ? e.message : String(e));
  }
  // Save chat history if possible
  try {
    if (relayState.chatroomRelay) relayState.chatroomRelay.saveHistory();
  } catch (e) {
    console.error("[CRASH] chat history save failed:", e && e.message ? e.message : String(e));
  }
  // Feedback pipeline: genuine internal failure → ask user → HQ
  try {
    if (feedbackRouter) feedbackRouter.reportPotentialIssue(`unhandledRejection: ${reason}`, { module: "main" });
  } catch (e) {
    console.error("[CRASH] feedback report failed:", e && e.message ? e.message : String(e));
  }
});

// ============================================
// CONFIG SYSTEM
// ============================================
const fileKeyring = require("./runtime/file-keyring");

// ── AME C72: config family moved to ./config-store.js (ctx: late-bound paths) ──
const configCtx = { DATA_DIR: null, CONFIG_FILE: null, fs, fileKeyring, safeStorage };
const { loadConfig, saveConfig, _decryptKeys } = require("./config-store")(configCtx);
const initCtx = {
  get memorySystem() {
    return memorySystem;
  },
  set memorySystem(v) {
    memorySystem = v;
  },
  get toolExecutor() {
    return toolExecutor;
  },
  set toolExecutor(v) {
    toolExecutor = v;
  },
  get DATA_DIR() {
    return DATA_DIR;
  },
  // 2026-10-20 Charles: TDZ FIX — RESOURCE_TIER is declared at ~L2468; a bare
  // shorthand here threw 'Cannot access before initialization' on EVERY boot
  // (9cd8ceea/f635ad45 — Mini 1 manual starts crashed). Getter defers binding
  // lookup to access time, matching the live-binding idiom of this object.
  get RESOURCE_TIER() {
    return RESOURCE_TIER;
  },
  loadConfig,
  saveConfig,
  getPath,
  get mainWindow() {
    return mainWindow;
  },
  get HQ_CONFIG() {
    return HQ_CONFIG;
  },
  get sessionTrustedTools() {
    return sessionTrustedTools;
  }, // TDZ FIX 2026-10-20: declared ~L918, bare shorthand crashed boot after RESOURCE_TIER fix
  ipcMain,
  app,
  dialog,
};
const { initMemorySystem, initToolExecutor } = require("./init-subsystems")(initCtx);
// ── AME C75: setupPaths moved to ./setup-paths.js (ctx: late-bound, live-bindings) ──
// setupPaths() ASSIGNS DATA_DIR/CONFIG_FILE/MEMORY_DIR module vars (get+set below) and
// syncs resolved values into configCtx (part code does: ctx.configCtx.DATA_DIR = ...).
const setupCtx = {
  get DATA_DIR() {
    return DATA_DIR;
  },
  set DATA_DIR(v) {
    DATA_DIR = v;
  },
  get CONFIG_FILE() {
    return CONFIG_FILE;
  },
  set CONFIG_FILE(v) {
    CONFIG_FILE = v;
  },
  get MEMORY_DIR() {
    return MEMORY_DIR;
  },
  set MEMORY_DIR(v) {
    MEMORY_DIR = v;
  },
  get configCtx() {
    return configCtx;
  },
  get HQ_CONFIG() {
    return HQ_CONFIG;
  },
  loadConfig,
  saveConfig,
  migrateAppDataIfNeeded,
  initWorkspace,
  cleanupOldMedia,
  app,
  fs,
  path,
};
const { setupPaths } = require("./setup-paths")(setupCtx);

// ── Boot config migrations MOVED (2026-11-24) ───────────────────────────────
// They used to run HERE, at module scope — before setupPaths() had assigned
// CONFIG_FILE. loadConfig() therefore read an undefined path and EVERY migration
// silently no-opped (clipboardAccess default, legacy approvedTools rename, and the
// approval-scope bare-name drop). They now run inside whenReady, immediately after
// setupPaths(): see src/main/whenready-boot-config.js.

// ── [W346] credentials env bridge: config store → process.env ───────────────
// src/account/* reads ops credentials from process.env, but a desktop install
// stores them in the encrypted config store (stripeKey, integrations.email.*,
// channels.telegram.*) — nothing bridged the two, so a fully configured machine
// still reported "creds MISSING" and every referral/checkout/notification path
// stayed degraded to TODO_NO_*. Runs AFTER boot-migrations (paths/config ready)
// and BEFORE integration+account init (which consumes the env). Fail-soft:
// a broken config logs a warning and the boot continues. Names only, never values.
require("./main/credentials-env-bridge").bridgeAtBoot({ loadConfig });

// ── [AME C531] integration + account init family → ./main/integration-account-init-family.js
// (initIntegrations L159-173 + impl require L179 + initAccountSystem wrapper L184-197 verbatim; live
//  lets stay here (crash-zone readers) — family writes back via setters; after boot-migrations for
//  TDZ: loadConfig const below, C227/C231 idiom). ──
const { initIntegrations, initAccountSystem } =
  require("./main/integration-account-init-family").createIntegrationAccountInitFamily({
    app,
    ipcMain,
    loadConfig,
    getDATA_DIR: () => DATA_DIR,
    getToolExecutor: () => toolExecutor,
    getMainWindow: () => mainWindow,
    setIntegrationManager: (v) => {
      integrationManager = v;
    },
    setBetaFeedback: (v) => {
      betaFeedback = v;
    },
    setFeedbackRouter: (v) => {
      feedbackRouter = v;
    },
  });

// ============================================
// MINIMAX AI CHAT - Simple version
// ============================================

// ChatWithAI - Direct call without queue
// ============================================
// TOOL EXECUTOR - centralized, security-gated
// ============================================
let toolExecutor = null;
// [REMOVED] toolRegistry — dead code, never called at runtime
// Session-level trust: tools the user approved for the duration of this run.
// Cleared on app restart. Stored in memory only (never persisted to disk).
const sessionTrustedTools = new Set();

// ── AME C226: chatWithAI + memory family moved to ./main/ai-chat-helpers.js (ctx DI, C224 relay-state idiom;
// live lets toolExecutor (L477) / MEMORY_DIR (L256) stay the single source of truth via getters). ──
const { chatWithAI, saveMemory, loadMemory, searchMemory } = require("./main/ai-chat-helpers")({
  loadConfig,
  performAPIRequest,
  relayState,
  fs,
  path,
  get toolExecutor() {
    return toolExecutor;
  },
  get MEMORY_DIR() {
    return MEMORY_DIR;
  },
});

// ============================================
// WINDOW CREATION
// ============================================

// [AME C70 2026-10-19] createWindow moved to ./window-init.js (was L2113-2656 @ 6d5d8d31).
// ctx accessors keep top-level `let mainWindow` the single source of truth (2 in-zone writes via setter; 56 outside readers untouched).
const { createWindow } = require("./window-init");
// [AME C227] autoSetupLocalAI moved to ./main/local-ai-setup.js (required here, BEFORE windowInitCtx eval — TDZ safety):
const { autoSetupLocalAI } = require("./main/local-ai-setup");

// [AME C231] checkSecurity moved to ./main/security-gate.js (was L506-518 @ b5dd1ead; factory DI loadConfig — config-store product, C230 recon; required here BEFORE windowInitCtx eval — TDZ safety, C227 idiom):
const { checkSecurity } = require("./main/security-gate")({ loadConfig });

const windowInitCtx = {
  loadConfig,
  path,
  fs,
  app,
  BrowserWindow,
  globalShortcut,
  systemPreferences,
  shell,
  nerveBus,
  QA_MODE,
  autoSetupLocalAI,
  checkSecurity,
  get mainWindow() {
    return mainWindow;
  },
  set mainWindow(v) {
    mainWindow = v;
  },
};

// ============================================
// IPC HANDLERS
// ============================================

// ─── QA / Nerve / Media-Normalize / Model / File-Link / TTS / Memory-Session registration ────
// Extracted AME C207 → src/ipc/qa-nerve-zone-registration.js (ctx getter DI, C190/C202 idiom).
// Live lets passed as getters (incl. integrationManager L176 + sessionManager L1217 — C204 census
// missed the former). Returns { aw } for quit-path shutdown (was inline const aw at old L1063).
const { aw } = require("./ipc/qa-nerve-zone-registration").registerQaZone(ipcMain, {
  chatWithAI,
  saveMemory,
  loadMemory,
  searchMemory,
  loadConfig,
  saveConfig,
  getPath,
  normalizeIncomingDataUri,
  modelProbe,
  InstructionEngine,
  WORKSPACE_DIR,
  getTelemetry: () => telemetry,
  getChatroomRelay: () => relayState.chatroomRelay,
  getChatroomRelayInitialized: () => relayState.chatroomRelayInitialized,
  getAgentRuntime: () => agentRuntime,
  getAiEnabled: () => aiKillSwitch.aiEnabled,
  getMemorySystem: () => memorySystem,
  getMainWindow: () => mainWindow,
  getDataDir: () => DATA_DIR,
  getHqConfig: () => HQ_CONFIG,
  getYoyLastUsage: () => relayState._yoyLastUsage,
  getIntegrationManager: () => integrationManager,
  getSessionManager: () => sessionManager,
  fs,
  path,
  app,
  BrowserWindow,
});

// Screenshot - save to file and return path (SECURITY GATED)
require("./ipc/screenshot-clipboard-handlers.js").register(ipcMain, {
  mainWindow,
  getDATA_DIR: () => DATA_DIR,
  DATA_DIR: undefined,
  getPath,
  checkSecurity,
  YOY_RELEASE_VERSION,
  HQ_CONFIG,
});

// Security Status
// === Integration + MCP + Security Settings handlers extracted to ipc/integration-mcp-handlers.js ===
require("./ipc/integration-mcp-handlers").register(ipcMain, {
  getIntegrationManager: () => integrationManager,
  getMcpManager: () => mcpManager,
  loadConfig,
  saveConfig,
  getToolExecutor: () => toolExecutor,
});

// === Channel connect/send handlers extracted to ipc/channel-connect-handlers.js ===
require("./ipc/channel-connect-handlers").register(ipcMain, { loadConfig, saveConfig });

// ============================================
// GMAIL INTEGRATION
// ============================================

// === File/Shell/Native handlers extracted to ipc/file-shell-handlers.js ===
require("./ipc/file-shell-handlers").register(ipcMain, { checkSecurity, loadConfig });

require("./ipc/memory-skill-handlers").register(ipcMain, {
  getDATA_DIR: () => DATA_DIR,
  toolExecutor: () => toolExecutor,
});

// ============================================
// TOPIC SYSTEM — IPC bridge to relay topic methods
// ============================================
require("./ipc/topic-handlers").registerTopicHandlers(ipcMain, {
  getChatroomRelay: () => relayState.chatroomRelay,
});
require("./ipc/card-tap-handlers").registerCardTapHandlers(ipcMain);

// ============================================
// SIMPLE CHATROOM RELAY - All channels go through Desktop
// ============================================

let sessionManager = null;

// [AME C202 2026-10-22] initAgentRuntime body extracted → src/main/init-agent-runtime.js (C190 DI; was L1219-1236).
const { initAgentRuntime: _mkAgentRuntime } = require("./main/init-agent-runtime");
function initAgentRuntime(aiProcessor) {
  agentRuntime = _mkAgentRuntime({ loadConfig, memorySystem, toolExecutor, DATA_DIR, mainWindow }, aiProcessor);
  return agentRuntime;
}

// [AME C68 2026-10-19] initChatroomRelay moved to ./chatroom-init.js (was L3648-4245 @ f856bc89).
// ctx accessors keep these top-level lets the single source of truth — outside readers untouched.
const chatroomInitCtx = {
  loadConfig,
  path,
  fs,
  os,
  get DATA_DIR() {
    return DATA_DIR;
  },
  get HQ_CONFIG() {
    return HQ_CONFIG;
  },
  get mainWindow() {
    return mainWindow;
  },
  get memorySystem() {
    return memorySystem;
  },
  get toolExecutor() {
    return toolExecutor;
  },
  get agentRuntime() {
    return agentRuntime;
  },
  get sessionManager() {
    return sessionManager;
  },
  get betaFeedback() {
    return betaFeedback;
  },
  // AME C224 (cluster-R knife-B): the 18 live getter/setter pairs that stood here were forwarded
  // verbatim from src/main/chatroom-relay-state.js via Object.defineProperties — live refs, zero snapshot
};
Object.defineProperties(chatroomInitCtx, Object.getOwnPropertyDescriptors(relayState));

const { initChatroomRelay } = require("./chatroom-init");

// ============================================
// APP STARTUP
// ============================================

// ── AME C525: APP STARTUP IPC registration band (6 registers: ai-kill-switch/ai-engine/
// autoloop-abort/cliany-ollama/integration-oauth/mlx) moved VERBATIM -> ./main/startup-ipc-band.js
// (factory DI, C426 ipc-wiring idiom; DATA_DIR live getter; mainWindow/QA_MODE snapshotted at
// module-load exactly as before — window is created later in whenReady). Returns aiKillSwitch
// (qa-zone L470 + whenready ctx readers), loadKillSwitch (boot call below), oauthHandlers. ────
const {
  aiKillSwitch,
  loadKillSwitch,
  oauthHandlers: _oauthHandlers,
} = require("./main/startup-ipc-band").createStartupIpcBand({
  ipcMain,
  app,
  mainWindow,
  relayState,
  QA_MODE,
  loadConfig,
  saveConfig,
  checkSecurity,
  BrowserWindow,
  MLXBridge,
  IS_APPLE_SILICON,
  mlxBridge,
  oauth,
  integrationManager,
  HQ_CONFIG,
  get DATA_DIR() {
    return DATA_DIR;
  },
});

// ─── RESOURCE TIER — ALWAYS FULL ────
// All YOY instances get ALL features: no lazy loading, no memory/crash guards, no tier blocking
// (ONNX 1.26.0+ fixed the macOS ARM64 SIGTRAP the old guards masked). Advisory-only:
// warn if RAM critically low, never block features.
const RESOURCE_TIER = "full";
const _totalRamGB = Math.round((os.totalmem() / 1024 / 1024 / 1024) * 10) / 10;
const _freeRamGB = Math.round((os.freemem() / 1024 / 1024 / 1024) * 10) / 10;

// Advisory memory warning — never blocks features
if (_totalRamGB <= 8) {
  console.log(`[Resource] ⚠️ WARNING: ${_totalRamGB}GB RAM — YOY may be unstable. Recommend 16GB+ for best experience.`);
}

console.log(`[Resource] Tier: FULL (${_totalRamGB}GB RAM, ${_freeRamGB}GB free) — all features enabled`);

// Expose to other modules via global
global.__YOY_RESOURCE_TIER = RESOURCE_TIER;

// ── [AME C481 2026-10-31] whenReady orchestration body extracted → ./main/whenready-orchestrator.js
// (verbatim body; mutable boot-time lets reach it via live getters/setters below — C224 idiom;
//  whenready-* family closing knife: this was the LAST big block in main.js)
require("./main/whenready-orchestrator")({
  app,
  YOY_RELEASE_VERSION,
  RESOURCE_TIER,
  _totalRamGB,
  _freeRamGB,
  aiKillSwitch,
  gmailOAuth,
  modelProbe,
  get aw() {
    return aw;
  },
  setupPaths,
  initTelemetry,
  loadConfig,
  saveConfig,
  initMemorySystem,
  initToolExecutor,
  initIntegrations,
  initAccountSystem,
  getPath,
  HQ_CONFIG,
  createWindow,
  windowInitCtx,
  get oauthHandlers() {
    return _oauthHandlers;
  },
  relayState,
  get dupGuardPromise() {
    return _dupGuardPromise;
  }, // [P3-148] live getter (C224 idiom)
  chatWithAI,
  initAgentRuntime,
  initChatroomRelay,
  chatroomInitCtx,
  mlxBridge,
  IS_APPLE_SILICON,
  mainDirname: __dirname,
  get DATA_DIR() {
    return DATA_DIR;
  },
  get CONFIG_FILE() {
    return CONFIG_FILE;
  },
  get memorySystem() {
    return memorySystem;
  },
  get sessionManager() {
    return sessionManager;
  },
  set sessionManager(v) {
    sessionManager = v;
  },
  get mcpManager() {
    return mcpManager;
  },
  set mcpManager(v) {
    mcpManager = v;
  },
  get mainWindow() {
    return mainWindow;
  },
  get integrationManager() {
    return integrationManager;
  },
  get autoUpdater() {
    return autoUpdater;
  },
});

// Auto-restart on crash — logs to crash.log, relaunches after 5s. Crash Guard, 3 layers:
// L1 EIO/EPIPE/ECONNRESET = headless stdout broken → silent return, never log; L2 rate limiter
// (max 5 real crashes/10s, then stop relaunching); L3 crash.log hard cap 5MB, then stop writing.
// [AME C218 2026-10-23] Crash Guard L2/L3 + auto-restart policy extracted → src/main/crash-guard-zone.js
// (factory DI: path/fs/app/nerveBus/_isBenignCrashError; registers the SECOND process.on("uncaughtException")
// at load — first/W55 benign-filter registration stays above).
require("./main/crash-guard-zone.js")({ path, fs, app, nerveBus, _isBenignCrashError });
// process.on('unhandledRejection', (reason, promise) => {
//   console.error('YOY UNHANDLED REJECTION:', reason);
// });

// ── [AME C527 2026-11-02] Registry + Backup/Restore IPC boot band extracted → ./main/registry-backup-band.js
// (factory DI, C525 startup-ipc-band idiom; verbatim body: registry pre-warm + YAR wiring →
//  registry.getAllVisible removeHandler → registry-proactive → backup/routine registrations, original
//  order; RegistryClient require moved with the band. LIVE getters mandatory: DATA_DIR/CONFIG_FILE/
//  MEMORY_DIR are boot-time lets — a snapshot would freeze undefined (C426 contract).)
const { _yoyRegistry } = require("./main/registry-backup-band").createRegistryBackupBand({
  ipcMain,
  relayState,
  mainWindow,
  loadConfig,
  saveConfig,
  getPath,
  get DATA_DIR() {
    return DATA_DIR;
  },
  get CONFIG_FILE() {
    return CONFIG_FILE;
  },
  get MEMORY_DIR() {
    return MEMORY_DIR;
  },
});

// ── Shutdown orchestration (extracted to ./main/shutdown-orchestrator — AME C423) ────
// Unified child-process cleanup + before-quit sequence now live in that module.
// GETTERS are mandatory: memorySystem / mcpManager / DATA_DIR are boot-time `let`s
// (assigned during app-ready) — passing frozen values would silently capture null.
const _shutdownOrch = require("./main/shutdown-orchestrator").createShutdownOrchestrator({
  app,
  getAw: () => aw,
  getMcpManager: () => mcpManager,
  getMlxBridge: () => mlxBridge,
  getMemorySystem: () => memorySystem,
  getDataDir: () => DATA_DIR,
  getNerveBus: () => nerveBus,
  getFileAgent: () => fileAgent,
});
// Alias keeps crash-handler call sites below (uncaught/benign zones) byte-identical.
const _cleanupAllChildProcesses = _shutdownOrch.cleanupAllChildProcesses;

// ── AME C530: autosave + quit-guard band moved to ./main/autosave-quit-band.js (factory DI,
// C224/C424/C426 idiom; 60s chat-history interval then quit force-exit guard, verbatim order;
// relayState passed via ctx — same singleton module instance, live mutations stay visible). ────
require("./main/autosave-quit-band").registerAutosaveQuitBand({ app, relayState });

// ── AME C528: Window lifecycle band (dock-click recreate + always-on agent) moved to
// ./main/window-lifecycle-band.js (factory DI, C224/C424/C426 idiom; verbatim handler order;
// live binding mainWindow via ctx getter — never destructured, would snapshot null) ────
require("./main/window-lifecycle-band").registerWindowLifecycleBand({
  app,
  BrowserWindow,
  createWindow,
  windowInitCtx,
  get mainWindow() {
    return mainWindow;
  },
});

// ── AME C426: IPC wiring family moved to ./main/ipc-wiring.js (ctx DI, C224/C424 idiom;
// verbatim registration order; live bindings via ctx getters: DATA_DIR / mainWindow / memorySystem) ────
require("./main/ipc-wiring").createIpcWiring({
  ipcMain,
  app,
  dialog,
  fs,
  loadConfig,
  saveConfig,
  checkSecurity,
  autoUpdater,
  dualUpdater,
  getPath,
  WORKSPACE_DIR,
  BrowserWindow,
  fileAgent,
  gmailSync,
  gmailOAuth,
  detectProvider,
  listProviders,
  getProviderSettings,
  sessionTrustedTools,
  relayState,
  HQ_CONFIG,
  get DATA_DIR() {
    return DATA_DIR;
  },
  get mainWindow() {
    return mainWindow;
  },
  get memorySystem() {
    return memorySystem;
  },
  // Live getter (set after wiring time via setIntegrationManager) — read by ipc-wiring's
  // loadImapCredentials bridge so email-sync-start can reach the IMAP connector's store.
  get integrationManager() {
    return integrationManager;
  },
});
