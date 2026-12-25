const logger = require("./runtime/logger.js");
const { makeWarnOnce, emsg } = require("./tools/warn-once-owner");
// Single owner for "which tools are trusted per-argument" — shared with the write half
// (main/approval-memory.addApprovedTool) so the check and the save cannot drift apart.
const { isScopeRequired, buildApprovalScopeKey } = require("./shared/approval-scope-tools");
// AME C73 — init-subsystems split (pin 1af4ff5a, surgery v2)
// Zones: main.js initMemorySystem (L170-308) + initToolExecutor (L1158-1328), byte-verbatim
//        modulo AST identifier swaps -> ctx.* (15 names incl. getter/setter live-bindings for
//        memorySystem/toolExecutor module vars — no setupPaths sync needed)
//        v2: shorthand props expanded { loadConfig, } -> { loadConfig: ctx.loadConfig, }
// ctx contract: { memorySystem (get/set), toolExecutor (get/set), DATA_DIR, RESOURCE_TIER,
//                loadConfig, saveConfig, getPath, mainWindow, HQ_CONFIG, sessionTrustedTools,
//                ipcMain, app, dialog } — late-bound getters in main.js initCtx

// 2026-10-19 C74 (Hugo Day) — CLOSURE FIX (C72-class, found in C73 split):
// initMemorySystem/initToolExecutor are MODULE-TOP-LEVEL, so the factory param
// `ctx` was never in their scope — every call threw "ctx is not defined" (caught
// by initMemorySystem try/catch → memory system silently dead on restart). Same
// bug+fix as config-store C72: module-scope `let ctx` assigned by the factory.
let ctx = null; // late-bound by the factory below (single consumer: main.js)
// W152 — Deep Task cap watcher handle (armed at the end of initToolExecutor).
let deepTaskCapWatch = null;
// W1110-A16 — Consolidation scheduler lifecycle. The hourly poll + the 5s warm-up
// were BOTH function-local: bound enough to unref (A3), but no caller could ever
// release them, and a second initMemorySystem() arm silently stacked a second
// hourly consolidation run. Module-level refs + stopConsolidationScheduler() fix both.
let _consolidationTimerRef = null;
let _consolidationStartupTimer = null;
// SINGLE OWNER for the browser-agent config triple — was THREE copy-pasted
// try{loadConfig}catch blocks. Their silent catch made a failed READ look like
// "no monitors" and a failed SAVE look successful. Fallbacks unchanged; the only
// added behaviour is a bounded log (first failure per key per process), reusing
// the existing warn-once owner rather than hand-rolling a second one.
const _cfgWarn = makeWarnOnce("CONFIG");
function _cfgAccess(ctx, key, fallback, mutate) {
  try {
    const cfg = ctx.loadConfig();
    if (mutate) {
      mutate(cfg);
      ctx.saveConfig(cfg);
      return;
    }
    return cfg[key] || fallback;
  } catch (e) {
    _cfgWarn(key, `${key} access failed`, emsg(e));
    return fallback;
  }
}
async function initMemorySystem() {
  try {
    // DCI Pure Memory — the ONLY memory system (no V3 fallback)
    const { DCIPureMemory } = require("./memory-dci-pure");
    ctx.memorySystem = new DCIPureMemory(ctx.DATA_DIR, { resourceTier: ctx.RESOURCE_TIER });
    logger.debug("[MAIN] Using DCI Pure Memory System (proven v10 — 93.7% benchmark)");

    const _dciConfig = _loadDciKeyConfig();
    await ctx.memorySystem.initialize(_dciConfig);
    _wireLegacyMemoryDir();
    _wireLocalEmbedder();
    _wireKnowledgeBaseSearch();
    _wireGenerativeService();
    _armConsolidationScheduler();
    _armLessonsIndexPrewarm();

    return ctx.memorySystem;
  } catch (e) {
    console.error("[MAIN] Memory init error:", e.message);
    return null;
  }
}

// ── r179 (debt row ::46 longfn) — single-owner helpers extracted from initMemorySystem ──

// The function was a 162-line body (lines 46-207): six wiring concerns inlined.

// Split rule — ONE owner each, zero second copies, no lint-threshold raises,

// no eslint-disable. Zones moved VERBATIM (indent -2); the only semantic delta:

// _loadDciKeyConfig returns the config instead of mutating a local let.

// Reads saved API keys via loadConfig() and builds the DCI provider-router config (primary = first key).
function _loadDciKeyConfig() {
  // ─── Read ALL saved API keys and pass to DCI Pure ───
  // DCI's initialize() uses internal-provider-router to pick the best LLM:
  //   1st: user's primary provider with more economical model
  //   2nd: other saved keys with economical models
  //   3rd: user's primary chat key as-is
  // Embeddings ALWAYS use local ONNX BGE-M3 — never API.
  let _dciConfig = {};
  try {
    // 2026-09-15 FIX: use loadConfig() (raw read + _decryptKeys) — reading
    // config.json raw here handed "djEw..." ciphertext to DCI's provider
    // router as if it were an API key -> 401 on every provider -> summarizer
    // dead -> agents looked unresponsive. loadConfig() is a hoisted function
    // declaration, so it is safe to call from this early init path.
    const _cfg = ctx.loadConfig();
    const _keys = _cfg.apiKeys || [];
    // First key = user's primary provider
    const _primaryProvider = _keys.length > 0 ? _keys[0].provider || null : null;
    _dciConfig = { apiKeys: _keys, primaryProvider: _primaryProvider };
    const _lockedN = _keys.filter((k) => k && k._locked).length;
    if (_lockedN > 0) {
      logger.debug(
        "[MAIN] DCI Pure: WARNING " +
          _lockedN +
          "/" +
          _keys.length +
          " key(s) LOCKED (decrypt failed) and will be skipped — relaunch from a desktop session",
      );
    }
    logger.debug(
      "[MAIN] DCI Pure: passing " +
        _keys.length +
        " keys to initialize (primary: " +
        (_primaryProvider || "none") +
        ")",
    );
  } catch (_) {
    logger.debug("[MAIN] DCI Pure: Could not load API keys from config.json");
  }
  return _dciConfig; // r179: helper returns the config (was a mutated function-local let)
}

// Wires the legacy memory dir into the DCI store when the API exists.
function _wireLegacyMemoryDir() {
  // ─── DCI Pure: wire legacy memory dir ───
  if (ctx.memorySystem?.store && typeof ctx.memorySystem.store.setLegacyDir === "function") {
    const legacyPath = ctx.getPath("legacyMemory", ctx.DATA_DIR);
    ctx.memorySystem.store.setLegacyDir(legacyPath);
    logger.debug("[MAIN] DCI Pure legacy memory dir wired:", legacyPath);
  }
}

// Initializes the local ONNX BGE-M3 embedder for semantic vector search (grep fallback on failure).
function _wireLocalEmbedder() {
  // ─── Initialize local BGE-M3 embedder for semantic vector search ───
  // DCI Pure's semantic.js checks global.localEmbedder — must be initialized before any search
  try {
    const localEmbedder = require("./memory/local-embedder");
    global.localEmbedder = localEmbedder;
    if (typeof localEmbedder.initialize === "function") {
      localEmbedder
        .initialize(ctx.DATA_DIR)
        .then(() => logger.debug("[MAIN] Local BGE-M3 embedder ready — semantic vector search ACTIVE"))
        .catch((e) => console.log("[MAIN] Local embedder init failed (grep fallback only):", e.message));
    }
  } catch (embedErr) {
    console.log("[MAIN] Local embedder not available (grep fallback only):", embedErr.message);
  }
}

// Wires global.knowledgeBaseSearch onto memorySystem.searchMemories (KB-powered email search).
function _wireKnowledgeBaseSearch() {
  // Wire knowledgeBaseSearch for email-intelligence module (KB-powered email search)
  if (typeof ctx.memorySystem.searchMemories === "function") {
    global.knowledgeBaseSearch = async ({ query, type, limit }) => {
      try {
        const results = await ctx.memorySystem.searchMemories(query, { type, limit });
        return Array.isArray(results) ? results : results?.results || [];
      } catch (_) {
        return [];
      }
    };
    logger.debug("[MAIN] global.knowledgeBaseSearch wired → memorySystem.searchMemories");
  }
}

// Injects GenerativeService into Consolidation for AI-powered promotions.
function _wireGenerativeService() {
  // Wire GenerativeService into Consolidation for AI-powered promotions
  try {
    const _gs = require("./runtime/sdk/generative-service");
    if (ctx.memorySystem.consolidation && typeof ctx.memorySystem.consolidation.setGenerativeService === "function") {
      ctx.memorySystem.consolidation.setGenerativeService(_gs);
    }
  } catch (e) {
    console.log("[MAIN] GenerativeService→Consolidation wiring skipped:", e.message);
  }
}

// Arms the consolidation lifecycle (5s warm-up + hourly poll, replace-not-stack, unref-released) and the weekly registry auto-update.
function _armConsolidationScheduler() {
  // v1.5.211: Wire consolidation scheduler — checkAndRun() was designed to be called
  // periodically but had no scheduler. Daily (11PM) and weekly consolidations never fired.
  // Run immediately on startup (catches missed consolidations), then every hour.
  if (ctx.memorySystem.consolidation) {
    // Delay startup consolidation 5s — lets semantic index + vector DB fully warm before reading
    // W1110-A16: this one-shot handle used to be DISCARDED (no binding, no unref) — a quit
    // inside the first 5s was pinned by it and consolidation ran after shutdown began.
    if (_consolidationStartupTimer) {
      clearTimeout(_consolidationStartupTimer);
      _consolidationStartupTimer = null;
    }
    _consolidationStartupTimer = setTimeout(() => {
      _consolidationStartupTimer = null; // settle-once: fired → handle is dead, nothing to clear
      const c = ctx.memorySystem.consolidation;
      if (c && typeof c.checkAndRun === "function") {
        c.checkAndRun().catch((e) => console.log("[Consolidation] Startup check error:", e.message));
      } else if (c && typeof c.runDailyConsolidation === "function") {
        c.runDailyConsolidation().catch((e) => console.log("[Consolidation] Startup daily run error:", e.message));
      }
      // else: silently skip — DCI memory handles consolidation internally
    }, 5000);
    if (_consolidationStartupTimer && typeof _consolidationStartupTimer.unref === "function") {
      _consolidationStartupTimer.unref();
    }
    // W1109-A3: bind + unref — a discarded hourly handle pinned the Electron
    // event loop past window close; unref lets the app quit cleanly (same
    // release pattern as scheduler health-family).
    // W1110-A16: replace-not-stack — a SECOND initMemorySystem() used to arm a second
    // hourly poll while the first kept running against the old memorySystem (the
    // module ref was never module-level, so nothing could release it).
    if (_consolidationTimerRef) {
      clearInterval(_consolidationTimerRef);
      _consolidationTimerRef = null;
      logger.debug("[MAIN] Consolidation scheduler re-armed — previous hourly poll released");
    }
    const _consolidationTimer = setInterval(
      () => {
        const c = ctx.memorySystem?.consolidation;
        // DCI memory has: runDailyConsolidation(), summarizeDay(), runWeeklyConsolidation()
        // Legacy memory has: checkAndRun()
        // Try both to support all memory implementations
        if (c && typeof c.checkAndRun === "function") {
          c.checkAndRun().catch((e) => console.log("[Consolidation] Hourly check error:", e.message));
        } else if (c && typeof c.runDailyConsolidation === "function") {
          c.runDailyConsolidation().catch((e) => console.log("[Consolidation] Daily run error:", e.message));
        }
        // If neither exists, silently skip — not an error
      },
      60 * 60 * 1000,
    ); // every 60 minutes
    if (typeof _consolidationTimer.unref === "function") _consolidationTimer.unref();
    _consolidationTimerRef = _consolidationTimer; // W1110-A16: module-level ref → clearable via teardown
    logger.debug("[MAIN] Consolidation scheduler wired (hourly)");

    // ── Weekly Registry Auto-Update (ONLY TRUTH, workspace-first) ──
    // Pulls latest ai-model-registry.json from GitHub weekly → merges → saves
    // to ~/YOY/workspace/ai-model-registry.json (unencrypted, survives source encryption).
    try {
      const { startWeeklyRegistryUpdate } = require("./ai/registry-auto-updater");
      startWeeklyRegistryUpdate();
    } catch (e) {
      console.warn("[MAIN] Registry auto-update scheduler failed to start:", e.message);
    }
  }
}

// [w1208 2026-12-07] Arms the RECENT LESSONS index warm, OFF the turn path.
// WHY: the lesson scan behind that prompt block stat'ed + read every lesson file on every
// turn (6,378 files on the biggest lanes). On the first turn after a boot that was 28-35 s of
// frozen window on Ivan - four instances were still loading their models and each small sync
// call waited behind them (token-stats stage clock preLLM-recallDone; `[freeze] lag 32598ms`).
// The index now reads each file once; this arms the async, chunked warm 15 s after boot so
// the first turn finds it built. Deferred past the window/show budget, unref'd (same release
// pattern as the consolidation timer), fail-open: the block still builds itself synchronously
// if the warm has not finished.
let _lessonsPrewarmTimer = null;
function _armLessonsIndexPrewarm() {
  try {
    if (_lessonsPrewarmTimer) {
      clearTimeout(_lessonsPrewarmTimer);
      _lessonsPrewarmTimer = null;
    }
    _lessonsPrewarmTimer = setTimeout(() => {
      _lessonsPrewarmTimer = null; // settle-once: fired → handle is dead, nothing to clear
      try {
        const { prewarmRecentLessons } = require("./runtime/sdk/context-prompt-family");
        const started = prewarmRecentLessons(ctx.DATA_DIR);
        if (started && typeof started.catch === "function") {
          started.catch((e) => console.log("[MAIN] Lessons index prewarm error (non-fatal):", e && e.message));
        }
      } catch (e) {
        console.log("[MAIN] Lessons index prewarm not started (non-fatal):", e && e.message);
      }
    }, 15000);
    if (_lessonsPrewarmTimer && typeof _lessonsPrewarmTimer.unref === "function") {
      _lessonsPrewarmTimer.unref();
    }
  } catch (e) {
    console.log("[MAIN] Lessons index prewarm not armed (non-fatal):", e && e.message);
  }
}

// ── r1120 (debt row ::209) — single-owner helpers extracted from initToolExecutor ──
// The function was a 217-line body (lines 209-425): THREE near-identical settle-once
// renderer gates (tool-approval 60s / browser-agent confirm 120s / captcha 300s),
// the approval-memory + Security-settings auto-approve checks, and the LAYER 2
// integrity-baseline handling, all inlined. Split rule — ONE owner each, zero
// second copies, no lint-threshold raises, no eslint-disable:
//   _rendererRequestGate  — THE settle-once gate (W1109-A3: clearTimeout on user
//                           answer, removeListener on timeout, late-answer no-op).
//   _approvalMemoryCheck  — session/permanent trust lookups (noCache-aware).
//   _securityAutoApprove  — Security-settings auto-approve (PC gate off; browser
//                           tools with openUrls consent).
//   _handleIntegrityResult— LAYER 2 baseline capture / TAMPERED dialog / OK log.
//   _armDeepTaskCapWatch  — W152 boot, fail-open.
// Delegates keep the C1008 class-5 registration shape — a local `const chan =
// \`<prefix>${requestId}\`` flows into ctx.ipcMain.once(chan, …) inside the owner —
// so the IPC parity scanner keeps resolving all three response-channel prefixes.
function _rendererRequestGate({ chan, sendChannel, sendPayload, timeoutMs, mapResponse }) {
  if (!ctx.mainWindow || ctx.mainWindow.isDestroyed()) return Promise.resolve(false);
  return new Promise((resolve) => {
    let _settled = false;
    // W1109-A3: settle-once + clearTimeout + listener cleanup — the old
    // dropped-timeout pattern left the timer armed after the user answered
    // (and stranded the ipcMain.once listener when the timeout won).
    const _onResponse = (_, response) => {
      if (_settled) return;
      _settled = true;
      clearTimeout(_timeout);
      // mapResponse (when given) interprets the payload — approval object vs
      // legacy bool — and records session trust; raw response never escapes.
      resolve(mapResponse ? mapResponse(response) : !!response);
    };
    ctx.mainWindow.webContents.send(sendChannel, sendPayload);
    ctx.ipcMain.once(chan, _onResponse);
    const _timeout = setTimeout(() => {
      if (_settled) return;
      _settled = true;
      ctx.ipcMain.removeListener(chan, _onResponse);
      resolve(false);
    }, timeoutMs);
  });
}

// APPROVAL TRUST SCOPE — argument-scoped approval memory (main path).
// Mirrors chatroom/relay-init-wiring.js _trustScopeKey semantics: command
// tools are scoped by their command string, file tools by resolved path,
// everything else keeps bare toolName (config-wide "Always Allow" format
// unchanged by design). Session trust for `ls -la` must never arm `rm -rf`.
const _approvalTrustScopeKey = (toolName, args) => {
  const _cmd = String((args && (args.command || args.cmd)) || "").trim();
  if (_cmd) return toolName + "|" + _cmd;
  const _raw = (args && (args.path || args.filePath || args.file_path)) || "";
  if (!_raw) return toolName; // gate payload carried no path → never over-narrow
  let _p = String(_raw).trim();
  try {
    const _os = require("os");
    const _path = require("path");
    if (_p === "~") _p = _os.homedir();
    else if (_p.startsWith("~/") || _p.startsWith("~\\")) _p = _path.join(_os.homedir(), _p.slice(2));
    _p = _path.normalize(_path.resolve(_p));
    if (process.platform === "win32") _p = _p.toLowerCase();
  } catch (_e) {
    return toolName + "|" + _p; // still scoped by the raw string, never bare
  }
  return toolName + "|" + _p;
};

async function _approvalMemoryCheck(toolName, args) {
  // ── Approval Memory: check if user has already permanently or session-trusted this tool ──
  // noCache:true = per-invocation confirmation (e.g. request_user_confirmation) — never store
  const isNoCacheCall = args && args.noCache === true;
  if (!isNoCacheCall) {
    // Session trust (this run only — not persisted)
    if (ctx.sessionTrustedTools.has(_approvalTrustScopeKey(toolName, args))) {
      logger.debug(`[ApprovalMemory] Session-approved: ${toolName}`);
      return true;
    }
    // Permanent trust (persisted to config)
    try {
      const cfg = ctx.loadConfig();
      const approved = Array.isArray(cfg.approvedTools) ? cfg.approvedTools : [];
      // [2026-11-25, row security:always-allow-persist-scope-mismatch] The write half
      // (main/approval-memory.addApprovedTool) persists the SCOPED key built by
      // shared/approval-scope-tools for every argument-scoped family (file path, shell
      // command, browser URL, mcp_*), and the boot migration DROPS bare entries for
      // those families. This check compared against the BARE tool name, so it could
      // never match what was written: "Always Allow" on read_file / shell_exec /
      // open_url / mcp_* was accepted, saved, and then ignored on the very next call —
      // the user saw the same dialog again for every file (the silent stall class from
      // 2026-11-23 13:57). Same owner on both sides now; bare names are still honoured
      // only for families that have no argument scope, so #4551/#4553/#4555 stay closed.
      const trustKey = isScopeRequired(toolName) ? buildApprovalScopeKey(toolName, args) : toolName;
      if (approved.includes(trustKey)) {
        logger.debug(`[ApprovalMemory] Auto-approved: ${toolName} (permanently trusted)`);
        return true;
      }
    } catch (e) {
      console.warn("[main:1116]", e);
    }
  }
  return false;
}

function _securityAutoApprove(toolName) {
  // Check if user has disabled the confirmation gate in Security settings
  // (power users can turn off dialogs; Layer 1 permission flags remain active)
  try {
    const _secCfg = ctx.loadConfig();
    if (_secCfg.security?.requirePcConfirmation === false) {
      logger.debug(`[ApprovalMemory] PC confirmation disabled by user — auto-approving: ${toolName}`);
      return true;
    }
    // Auto-approve open_url / browser tools when user has explicitly enabled URL/browser
    // access in Security settings. The Security toggle IS the consent — showing an additional
    // per-invocation dialog is redundant and confusing ("I already ticked 'use own browser'").
    const _browserTools = new Set([
      "open_url",
      "web_navigate",
      "web_click",
      "web_type",
      "web_get_text",
      "web_screenshot",
      "web_get_html",
      "web_extract_links",
      "web_wait_for",
      "web_search_google",
    ]);
    if (_browserTools.has(toolName) && _secCfg.security?.openUrls !== false) {
      logger.debug(`[ApprovalMemory] Browser tool auto-approved (openUrls enabled): ${toolName}`);
      return true;
    }
  } catch (_e) {
    // Was an EMPTY catch — a throwing loadConfig() or malformed security
    // block made the ENTIRE auto-approve branch vanish with no trail: the
    // gate silently fell back to the dialog every time, indistinguishable
    // from "user never enabled it". Bounded: one warn per gated call, code
    // only (never err.message — config contents must not reach the log).
    logger.warn(
      `[ApprovalMemory] security-config auto-approve check failed for ${toolName} (${_e?.code || "error"}) - falling back to approval dialog`,
    );
  }
  return false;
}

async function _handleIntegrityResult(integrityResult) {
  // LAYER 2: Capture integrity baseline on first run, verify on subsequent runs
  if (integrityResult.status === "no_baseline") {
    ctx.toolExecutor.captureIntegrityBaseline();
    logger.debug("[MAIN] Integrity baseline created");
  } else if (integrityResult.status === "TAMPERED") {
    const changedFiles = Array.isArray(integrityResult.files)
      ? integrityResult.files.map((f) => f.file).filter(Boolean)
      : [];
    if (ctx.app.isPackaged) {
      console.error("[MAIN] INTEGRITY WARNING:", integrityResult.files);
      // Production: surface to user + offer repair (re-baseline current files)
      try {
        const { response } = await ctx.dialog.showMessageBox({
          type: "warning",
          title: "Integrity check failed",
          message: "Some application files were modified since installation.",
          detail:
            (changedFiles.length
              ? `Modified files:\n${changedFiles.slice(0, 10).join("\n")}${changedFiles.length > 10 ? `\n… and ${changedFiles.length - 10} more\n\n` : ""}`
              : "") +
            "This may be tampering or a partial update. Reset the baseline to accept the current files, or quit and reinstall.",
          buttons: ["Reset baseline (accept current files)", "Quit"],
          defaultId: 1,
          noLink: true,
        });
        if (response === 0) {
          ctx.toolExecutor.captureIntegrityBaseline();
          logger.debug("[MAIN] Integrity baseline reset by user — current files accepted");
        } else {
          ctx.app.quit();
        }
      } catch (dlgErr) {
        console.error("[MAIN] Integrity warning dialog failed:", dlgErr?.message || dlgErr);
      }
    } else {
      logger.debug("[MAIN] Dev build changes detected:", changedFiles.join(", ") || "modified files");
    }
  } else if (integrityResult.status === "OK") {
    logger.debug("[MAIN] Integrity check passed - all source files verified");
  }
}

function _armDeepTaskCapWatch() {
  // W152 — arm the Deep Task 20-minute cap clock (Bible §4 / §5).
  // Until now `deep-task-cap-watch.js` had no caller anywhere in the app, so an
  // overrunning task kept running, billed correctly never, and could not even
  // render a banner until the user's NEXT instruction arrived. The gate is
  // created lazily, so the watcher resolves it per sweep instead of at boot.
  // Fail-open: a broken watcher must never block startup.
  try {
    const { startDeepTaskCapWatch } = require("./account/deep-task-cap-watch-boot.js");
    deepTaskCapWatch = startDeepTaskCapWatch({ toolExecutor: ctx.toolExecutor });
  } catch (e) {
    console.warn("[MAIN] Deep Task cap watch skipped (non-fatal):", e && e.message);
  }
}

async function initToolExecutor() {
  const { ToolExecutor } = require("./tool-executor");
  ctx.toolExecutor = new ToolExecutor({
    loadConfig: ctx.loadConfig,
    dataDir: ctx.DATA_DIR,
    mainWindow: ctx.mainWindow,
    devMode: ctx.HQ_CONFIG?.devMode === true,
    developerMode: ctx.loadConfig()?.security?.developerMode === true, // standard user developer mode
    projectRoot: __dirname.replace(/[\\/]src$/, ""), // repo root for source writes
    approvalCallback: async (toolName, args) => {
      if (await _approvalMemoryCheck(toolName, args)) return true;
      if (_securityAutoApprove(toolName)) return true;
      // Show approval gate in renderer — waits for user Reject / Allow Once / Session / Always Allow
      const requestId = `approval_${Date.now()}`;
      const chan = `tool-approval-response-${requestId}`;
      return _rendererRequestGate({
        chan,
        sendChannel: "tool-approval-request",
        sendPayload: { requestId, toolName, args },
        timeoutMs: 60000, // 60s timeout → auto-reject
        mapResponse: (response) => {
          // response is { approved: bool, remember: 'once'|'session'|'always' } or legacy bool
          const granted = typeof response === "object" ? !!response.approved : !!response;
          const remember = typeof response === "object" ? response.remember || "once" : "once";
          if (granted && remember === "session") {
            ctx.sessionTrustedTools.add(_approvalTrustScopeKey(toolName, args));
            logger.debug(`[ApprovalMemory] Session trust granted: ${toolName}`);
          }
          // 'always' case: renderer calls saveApprovedTool IPC directly — no extra work here
          return granted;
        },
      });
    },
    browserAgentConfirmCallback: async ({ requestId, action, summary, details }) => {
      // Show Browser Agent confirmation modal in renderer.
      // Blocks agent execution until user clicks Approve or Cancel.
      const chan = `browser-agent-confirm-response-${requestId}`;
      return _rendererRequestGate({
        chan,
        sendChannel: "browser-agent-confirm",
        sendPayload: { requestId, action, summary, details },
        timeoutMs: 120000, // 120s timeout → auto-cancel (generous for reading)
      });
    },
    browserAgentCaptchaCallback: async ({ requestId, captchaType, url, message }) => {
      // Notify user that a CAPTCHA was detected. User solves it manually
      // in the visible browser window, then clicks "Done" in YOY.
      const chan = `browser-agent-captcha-response-${requestId}`;
      return _rendererRequestGate({
        chan,
        sendChannel: "browser-agent-captcha",
        sendPayload: { requestId, captchaType, url, message },
        timeoutMs: 300000, // 5min timeout — CAPTCHAs take time
      });
    },
    browserAgentLiveCardCallback: (channel, payload) => {
      // [2026-12-24 LIVE-CARD] Push the backend-browser live frame / login-ask card
      // straight into the chatroom — same window the approval gates already use.
      try {
        if (ctx.mainWindow && ctx.mainWindow.webContents) {
          ctx.mainWindow.webContents.send(channel, payload);
        }
      } catch (e) {
        logger.debug("[BrowserLiveCard] send skipped:", (e && e.message) || e);
      }
    },
    browserAgentGetProfile: async () => _cfgAccess(ctx, "browserAgentProfile", {}),
    browserAgentGetMonitors: async () => _cfgAccess(ctx, "priceMonitors", []),
    browserAgentSaveMonitors: (monitors) =>
      _cfgAccess(ctx, "priceMonitors", [], (c) => {
        c.priceMonitors = monitors;
      }),
  });
  await _handleIntegrityResult(ctx.toolExecutor.verifyIntegrity());
  logger.debug("[MAIN] Tool executor initialized");
  _armDeepTaskCapWatch();
  // [REMOVED] Tool Capability Registry init — dead code, never called at runtime
}

// W1110-A16 — idempotent teardown for the consolidation scheduler.
// Before this, both handles (hourly poll + 5s warm-up) were unreachable from any
// caller: shutdown, profile switch, or a test could not release them. Returns the
// number of handles actually released, so callers/tests can prove it is a no-op
// on the second call instead of guessing.
function stopConsolidationScheduler() {
  let released = 0;
  if (_consolidationTimerRef) {
    clearInterval(_consolidationTimerRef);
    _consolidationTimerRef = null;
    released++;
  }
  if (_consolidationStartupTimer) {
    clearTimeout(_consolidationStartupTimer);
    _consolidationStartupTimer = null;
    released++;
  }
  return released;
}

module.exports = (_ctx) => {
  ctx = _ctx; // late-bind module scope BEFORE any call (C72 closure-fix pattern)
  return {
    initMemorySystem,
    initToolExecutor,
    // W152 — read-only: lets diagnostics/tests prove the cap clock is armed.
    getDeepTaskCapWatch: () => deepTaskCapWatch,
    // W1110-A16 — release the hourly consolidation poll + the 5s warm-up timer.
    stopConsolidationScheduler,
    // W1110-A16 — read-only: lets diagnostics/tests prove no poll is left armed.
    getConsolidationSchedulerState: () => ({
      hourlyArmed: !!_consolidationTimerRef,
      startupArmed: !!_consolidationStartupTimer,
    }),
  };
};
