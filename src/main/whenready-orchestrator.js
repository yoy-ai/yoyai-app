const logger = require("../runtime/logger.js");
const startupTiming = require("../runtime/startup-timing.js");
// ── [AME C481 2026-10-31] whenReady orchestration extracted → this module ──────────
// Body verbatim from src/main.js L641-738 (C188-C198 whenready-* family closing knife)
// EXCEPT mutable boot-time lets: getter/setter bodies forward to ctx.* at ACCESS time
// (C224 live-binding idiom — plain destructure would freeze null at require time; the
// C426 ipc-wiring P0 and C173 crash were exactly this trap).
// mainDirname = __dirname of the original src/ (host) — keeps projectRoot/appRoot identical.
module.exports = function createWhenreadyOrchestrator(ctx) {
  const {
    app,
    YOY_RELEASE_VERSION,
    RESOURCE_TIER,
    _totalRamGB,
    _freeRamGB,
    aiKillSwitch,
    gmailOAuth,
    modelProbe,
    aw,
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
    oauthHandlers,
    relayState,
    chatWithAI,
    initAgentRuntime,
    initChatroomRelay,
    chatroomInitCtx,
    mlxBridge,
    IS_APPLE_SILICON,
    mainDirname,
  } = ctx;

  app.whenReady().then(async () => {
    // ── BUILD IDENTITY + AUTO-RESTART — extracted to src/main/whenready-boot-diag.js (AME C188) ──
    // [win-sync w1146] C188 shipped a FACTORY; the returned init was never called, so the build-identity
    // lines and the AutoRestart deploy-lag watcher have been dead since 2026-10-22.
    require("./whenready-boot-diag")({ YOY_RELEASE_VERSION })();

    // ── [2026-11-26] APP NAP DURABLE FIX — Mini2 fleet catatonia (09:51/10:15 freeze) ──
    // Kernel-verified: macOS App Nap suspends idle agent processes (ports listen, never
    // accept). W329 switches cover Chromium throttling; this powerSaveBlocker covers the
    // process itself. Fail-open + idempotent (see whenready-appnap.js contract).
    require("./whenready-appnap")({ app });

    logger.debug("YOY starting...");
    console.log("AI Fail-Safe: " + (aiKillSwitch.aiEnabled ? "ENABLED" : "DISABLED"));
    logger.debug("Resource Tier: " + RESOURCE_TIER + " (" + _totalRamGB + "GB RAM)");

    // ── [P3-148 2026-11-01] CDP BIND RECOVERY — decide before anything expensive boots ──
    // If DuplicateMainGuard retired a stale generation this boot, our --remote-debugging-port
    // bind already failed (Chromium never retries it) → the app would run blind (CDP 000)
    // until a human kickstart. Relaunch once instead (marker argv makes a loop impossible).
    try {
      const recoverCdp = require("./cdp-bind-recovery").createWhenreadyCdpRecovery({
        app,
        argv: process.argv,
        guardPromise: ctx.dupGuardPromise,
        logger: console,
      });
      if (await recoverCdp()) return; // replacement process is starting — abandon this boot
    } catch (e) {
      console.warn(`[P3-148] CDP bind recovery unavailable (fail-open): ${e && e.message}`);
    }

    // ── [2026-11-02] CDP BLIND WATCH — the P3-148 gap: a FRESH boot can also fail the
    // one-shot DevTools bind (free port, loaded machine, half-closed socket from an
    // earlier tree-kill). Chromium never retries, so the app runs blind (CDP 000)
    // forever and only a human restart cured it. Watch 20s, relaunch once, marker
    // makes a loop impossible. Fire-and-forget: boot never waits on it.
    try {
      require("./cdp-blind-watch").createWhenreadyBlindWatch({
        app,
        argv: process.argv,
        logger: console,
      })();
    } catch (e) {
      console.warn("[CDP-BLIND] watch unavailable (fail-open):", e && e.message);
    }

    // ── PACK INTEGRITY — extracted to src/main/whenready-packint.js (AME C189) ──
    require("./whenready-packint")();

    // ── GMAIL OAUTH — extracted to src/main/whenready-gmail-oauth.js (AME C190) ──
    require("./whenready-gmail-oauth")({ loadConfig, gmailOAuth });
    // ── PREWARM (oracle + Kokoro TTS) — extracted to src/main/whenready-prewarm.js (AME C198) ──
    // [G1 2026-10-24] C198 dropped this call (only the comment was left): since
    // 2026-10-22 11:11 every instance lost modelProbe.warmupOracle() AND the 45s
    // Kokoro pre-warm — first TTS paid the full 20-30s cold start. Restored.
    require("./whenready-prewarm")({ modelProbe, aw });
    // ── BOOT CONFIG — extracted to src/main/whenready-boot-config.js (AME C195) ──
    require("./whenready-boot-config")({ setupPaths, initTelemetry, loadConfig, saveConfig });

    // ============================================
    // DATA MIGRATION → MCP MANAGER — AME C171: block moved VERBATIM to
    // ./main/whenready-init-core.js (internal order preserved; DI live-bindings).
    // ============================================
    const initWhenreadyCore = require("./whenready-init-core")({
      get DATA_DIR() {
        return ctx.DATA_DIR;
      },
      initMemorySystem,
      initToolExecutor,
      get memorySystem() {
        return ctx.memorySystem;
      },
      set sessionManager(v) {
        ctx.sessionManager = v;
      },
      get sessionManager() {
        return ctx.sessionManager;
      }, // C173 fix 2026-10-22: setter WITHOUT getter — whenready-init-core.js:52 read ctx.sessionManager → undefined → crash 'reading startSession'（每部機重啟即死）
      set mcpManager(v) {
        ctx.mcpManager = v;
      },
      get mainWindow() {
        return ctx.mainWindow;
      },
      projectRoot: mainDirname,
      getPath,
      get mcpManager() {
        return ctx.mcpManager;
      },
      HQ_CONFIG,
      initIntegrations,
      get integrationManager() {
        return ctx.integrationManager;
      },
    });
    startupTiming.phaseStart("init-core");
    await initWhenreadyCore();
    startupTiming.phaseEnd("init-core");

    // ============================================
    // ACCOUNT & BILLING - Initialize
    // ============================================
    startupTiming.phaseStart("account-system");
    const accountSession = await initAccountSystem();
    startupTiming.phaseEnd("account-system");
    logger.debug("[MAIN] Account session:", accountSession.loggedIn ? "authenticated" : "guest");

    createWindow(windowInitCtx);
    if (oauthHandlers?.startOAuthCallbackServer) oauthHandlers.startOAuthCallbackServer();

    // ── [2026-12-21] ROSETTA GUARD — Intel build running on Apple Silicon ──
    // macOS 26.4+ warns "Support Ending for Intel-based Apps"; Rosetta is removed in
    // macOS 28. Show a one-time (per version) notice + link to the arm64 build.
    // Delayed so it never blocks the first paint; the guard itself is fail-open.
    setTimeout(() => {
      try {
        require("./rosetta-guard").maybeWarnRosetta({ app, logger, version: YOY_RELEASE_VERSION });
      } catch (e) {
        console.debug("[rosetta-guard] skipped:", e && e.message);
      }
    }, 2500);

    // ── WORKSPACE OUTPUT WATCHER — extracted to src/main/whenready-watcher.js (AME C175) ──
    try {
      require("./whenready-watcher").registerWorkspaceWatcher({
        get telegramHandler() {
          return relayState.telegramHandler;
        },
      });
    } catch (e) {
      console.warn("[MAIN] Output watcher unavailable:", e.message);
    }

    // ── AUTO-UPDATE staggered schedule — extracted to src/main/whenready-autoupdate.js (AME C175) ──
    require("./whenready-autoupdate").registerAutoUpdate({
      get autoUpdater() {
        return ctx.autoUpdater;
      },
    });

    // ── COMM PHASE 1 — extracted to src/main/whenready-comm.js (AME C179) ──
    startupTiming.phaseStart("comm-phase1");
    await require("./whenready-comm")({
      get loadConfig() {
        return loadConfig;
      },
      get CONFIG_FILE() {
        return ctx.CONFIG_FILE;
      },
      get memorySystem() {
        return ctx.memorySystem;
      },
      get mlxBridge() {
        return mlxBridge;
      },
      get IS_APPLE_SILICON() {
        return IS_APPLE_SILICON;
      },
      get chatWithAI() {
        return chatWithAI;
      },
      get initAgentRuntime() {
        return initAgentRuntime;
      },
      get initChatroomRelay() {
        return initChatroomRelay;
      },
      get chatroomInitCtx() {
        return chatroomInitCtx;
      },
    })();
    startupTiming.phaseEnd("comm-phase1");
    // PROVIDER CHAIN READY — agent runtime + relay + AI-engine IPC are wired, so a
    // renderer chat message can now be routed to a provider. Measured, not gated.
    startupTiming.mark("providerChainReady");

    // ── SYSTEM TRAY — extracted to src/main/whenready-tray.js (AME C184) ──
    require("./whenready-tray")({
      get mainWindow() {
        return ctx.mainWindow;
      },
      get HQ_CONFIG() {
        return HQ_CONFIG;
      },
      appRoot: mainDirname,
    })();
    // [win-sync w1146] C184 shipped the same shape: without the trailing () the system tray has never
    // been created since the extraction (the row of YOY icons next to the clock is the designed state).

    // Chatroom relay is initialized via communication module or fallback path above

    // ── LIFECYCLE PIN + SILENT TOOL INSTALL — extracted to src/main/whenready-lifecycle.js (AME C187) ──
    // [win-sync w1146] C187: the lifecycle body (local-AI pins, event-loop lag watch, tier1 silent
    // installer) has been DEAD since 2026-10-22 — which is also why the venv/Playwright never
    // auto-installed on a fresh machine.
    require("./whenready-lifecycle")({ loadConfig, saveConfig })();

    logger.debug("YOY ready!");

    // ── CosyVoice startup block REMOVED (deprecated, 2026-04-22) ────
    // Mandatory auto-setup cloned 9GB model on first run, blocked startup, crashed Windows
    // (git submodule failures). TTS stack: Kokoro → OS native → Piper. CosyVoice still
    // available on-demand via IPC (tts:cosyvoice-setup) if user opts in.
  });
};
