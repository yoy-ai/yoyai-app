/**
 * whenReady init core — extracted from src/main.js (AME C171, HugoDay).
 * DATA MIGRATION → SUPREME MEMORY V3 → TOOL EXECUTOR → MCP MANAGER, moved
 * VERBATIM from main.js L1577-1646 @ 9ea2da65 (2026-10-22). Statement order
 * unchanged — zero behavior change. Only substitutions (DI per instance-lock.js
 * C168/C169r + initCtx idiom):
 *   DATA_DIR / memorySystem / mainWindow → ctx getters (live bindings)
 *   sessionManager / mcpManager          → ctx setters (top-level lets in main.js)
 *   __dirname                            → projectRoot (main.js's __dirname = src/)
 * C173 (2026-10-22): + PLUGIN SLOT / OPEN PLUGIN LAYER / CAPABILITY PROBE /
 * INTEGRATIONS / health-drift 區段 (main.js L1592-1667 verbatim + ctx DI).
 * Identifiers: getPath/HQ_CONFIG/initIntegrations 值注入; mcpManager/integrationManager
 * live-getter (slet 喺 main.js); shorthand 還原 { k: ctx.k }; sibling require 一律 ../ (C172 鐵律);
 * 模組頭補 path/os node-builtin require。
 *   global.mcpManager property name      → PRESERVED (public global API)
 */
"use strict";

const path = require("path");
const os = require("os");
const logger = require("../runtime/logger.js");

module.exports = function createWhenreadyInitCore(ctx) {
  const { initMemorySystem, initToolExecutor, projectRoot } = ctx;
  return async function initWhenreadyCore() {
    // ============================================
    // DATA MIGRATION — run once before memory init
    // Migrates orphaned data from old "yoyai" dir → current "YOY AI" dir
    // ============================================
    try {
      const { runMigration } = require("../runtime/data-migration");
      runMigration(ctx.DATA_DIR);
    } catch (e) {
      console.log("[Main] Data migration error (non-fatal):", e.message);
    }

    // ============================================
    // SUPREME MEMORY V3 - Initialize FIRST
    // ============================================
    await initMemorySystem();
    global._memoryReady = true; // Startup gate — renderer can now safely access memory
    logger.debug("[MAIN] Memory system ready:", ctx.memorySystem ? "YES" : "NO");

    // [P0] Session Manager - Context Governance Layer
    const { SessionManager } = require("../ai/session-manager");
    ctx.sessionManager = new SessionManager({
      dataDir: ctx.DATA_DIR,
      maxTokens: 100000, // Same as memory system
      warnAtPercent: 80, // Warn at 80%
      compactAtPercent: 50, // [P0] Compact at 50% per heartbeat protocol
      checkpointInterval: 25, // Checkpoint more frequently for P0
    });
    ctx.sessionManager.startSession(`yoysession-${Date.now()}`);
    logger.debug("[MAIN] Session Manager initialized:", ctx.sessionManager.getStatus().sessionId);

    // ============================================
    // TOOL EXECUTOR - Initialize
    // ============================================
    initToolExecutor();

    // ============================================
    // MCP MANAGER - Model Context Protocol
    // ============================================
    const { MCPManager: MCPManagerClass } = require("../mcp/mcp-manager");
    ctx.mcpManager = new MCPManagerClass({ projectRoot: projectRoot });
    global.mcpManager = ctx.mcpManager;
    ctx.mcpManager
      .initialize()
      .then(() => {
        logger.debug("[MCP] Manager initialized:", ctx.mcpManager.servers.size, "servers");
      })
      .catch((e) => console.warn("[MCP] Init error:", e.message));

    // Wire MCP events to renderer (must be after ctx.mcpManager instantiation)
    ctx.mcpManager.on("server:started", (data) => {
      if (ctx.mainWindow && !ctx.mainWindow.isDestroyed()) {
        ctx.mainWindow.webContents.send("mcp-server-started", data);
      }
    });
    ctx.mcpManager.on("server:stopped", (data) => {
      if (ctx.mainWindow && !ctx.mainWindow.isDestroyed()) {
        ctx.mainWindow.webContents.send("mcp-server-stopped", data);
      }
    });
    ctx.mcpManager.on("server:error", (data) => {
      if (ctx.mainWindow && !ctx.mainWindow.isDestroyed()) {
        ctx.mainWindow.webContents.send("mcp-server-error", data);
      }
    });
    ctx.mcpManager.on("server:crashed", (data) => {
      if (ctx.mainWindow && !ctx.mainWindow.isDestroyed()) {
        ctx.mainWindow.webContents.send("mcp-server-crashed", data);
      }
    });

    // ============================================
    // PLUGIN SLOT MANAGER
    // ============================================
    const { PluginSlotManager } = require("../mcp/plugin-slot-manager");
    // Edition-aware skill slots: HQ/sandbox builds = unlimited (0), public = 3
    const _skillMaxSlots = ctx.HQ_CONFIG ? 0 : 3; // 0 = unlimited
    const pluginSlotManager = new PluginSlotManager({
      mcpManager: ctx.mcpManager,
      configDir: ctx.getPath("mcpConfig", ctx.DATA_DIR),
      maxSlots: _skillMaxSlots,
    });
    global.pluginSlotManager = pluginSlotManager;
    pluginSlotManager.syncWithMCPManager();

    // ── FIRST-RUN STARTER PACK — seed curated example skills once ──
    // New user with ZERO registered skills → install curated starter pack (fetch,
    // sequential-thinking, context7, time) so Extensions tab shows working MCP examples.
    // Idempotent: skips present skills; never runs again once any skills exist.
    try {
      const starterSlotState = (() => {
        try {
          const fs = require("fs");
          const slotsPath = path.join(ctx.getPath("mcpConfig", ctx.DATA_DIR), "plugin-slots.json");
          if (!fs.existsSync(slotsPath)) return { skills: {} };
          return JSON.parse(fs.readFileSync(slotsPath, "utf8"));
        } catch (_) {
          return { skills: {} };
        }
      })();
      const skillCount = Object.keys(starterSlotState.skills || {}).length;
      if (skillCount === 0) {
        const { seedStarterPack } = require("../mcp/skill-installer");
        // skill-installer accepts an absolute dataRoot only (app.getPath("userData")).
        // No bare-name fallback: with no absolute path there is nowhere safe to
        // install, so the seed is reported as skipped instead of inventing a name.
        if (typeof ctx.DATA_DIR === "string" && path.isAbsolute(ctx.DATA_DIR)) {
          const seedRes = seedStarterPack(ctx.DATA_DIR);
          console.log(
            `[MAIN] First-run starter pack seeded:`,
            seedRes.installed,
            "installed,",
            seedRes.skipped,
            "skipped",
          );
        } else {
          console.warn("[MAIN] Starter pack seed skipped: DATA_DIR is not an absolute path");
        }
      } else {
        logger.debug(`[MAIN] Skills already present (${skillCount}) — skipping starter pack seed`);
      }
    } catch (e) {
      console.warn(`[MAIN] Starter pack seed skipped: ${e.message}`);
    }

    // ============================================
    // OPEN PLUGIN LAYER — close-source boundary
    // ============================================
    const { OpenPluginLayer } = require("../mcp/open-plugin-layer");
    const openPluginLayer = new OpenPluginLayer({ extensionsDir: path.join(os.homedir(), "YOY", "Extensions") });
    global.openPluginLayer = openPluginLayer;
    const oplBoundary = openPluginLayer.verifyBoundary();
    if (oplBoundary.status !== "OK") {
      console.warn("[OPL] Boundary issues:", oplBoundary.issues);
    } else {
      const oplStats = openPluginLayer.getStats();
      logger.debug("[OPL] Plugin layer ready:", oplStats.validPlugins, "valid plugins,", oplStats.byType);
    } // ============================================
    // CAPABILITY PROBE - Run at startup (fire-and-forget)
    // ============================================
    setImmediate(() => {
      const { runProbe } = require("../capability-probe");
      runProbe().catch((e) => console.warn("[Capability Probe] startup error:", e.message));
    });

    // ============================================
    // INTEGRATIONS - Initialize
    // ============================================
    ctx.initIntegrations();
    logger.debug("[MAIN] Integration manager ready:", ctx.integrationManager ? "YES" : "NO");

    // Wire Integration Health Drift — Midnight Review Phase D
    // Tests configured integrations every 7 days; surfaces failures in morning brief.
    if (ctx.integrationManager && ctx.memorySystem) {
      try {
        const { initIntegrationHealthDrift } = require("../integrations/health-drift");
        initIntegrationHealthDrift({ integrationManager: ctx.integrationManager, dataDir: ctx.DATA_DIR });
        ctx.integrationHealthDriftInitFailed = false;
      } catch (_e) {
        // A130 (W1110): NON-FATAL — startup must keep going — but never silent.
        // If this init throws (module renamed/missing, bad dataDir, scheduler
        // wiring throw) the 7-day drift test NEVER runs, so the morning brief
        // quietly loses its integration-health section forever with zero trace
        // anywhere. Flag is machine-readable so a probe can tell
        // "drift never scheduled" apart from "drift ran and found nothing".
        // Deliberately reads NO field off _e (A128 lesson: a hostile getter on
        // the thrown value throws again from inside the catch handler).
        ctx.integrationHealthDriftInitFailed = true;
        console.warn(
          "[MAIN] Integration health drift NOT started — 7-day integration checks will not run, " +
            "morning-brief integration-health section will be missing (non-fatal, startup continues)",
        );
      }
    }
  };
};
