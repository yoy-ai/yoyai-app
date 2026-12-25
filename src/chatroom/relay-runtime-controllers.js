// relay-runtime-controllers.js — [AME C87] runtime controller wiring band,
// extracted byte-verbatim from relay.js init() L457-765 @ b8f77981 (309L/16,009B).
// Five non-fatal try bands + one model-probe block:
//   1. TaskScheduler + routineAgent bridge (IPC/Telegram/execFn/mission runner)
//   2. AutoLoopController (iterative scan/fix/verify)
//   3. RefineLoop (silent task refinement)
//   4. SmartRouter (multi-preference routing + recovery timer)
//   5. APIHealthMonitor (circuit breaker) + daily model-availability probe
// Factory form (C86 lineage — wiring statements, not class methods):
//   wireRuntimeControllers.call(this, config, dataDir)
// Captures exactly two init() locals as explicit params: config, dataDir.
// All requires below resolve identically from src/chatroom/ (C86 G6 doctrine).
const { BrowserWindow } = require("electron");
const logger = require("../runtime/logger");

// Single owner: bounded catch log. Was inline `if (global.YOY_DEBUG) console.warn(
// "[catch]", e?.message ? e.message : String(e).slice(0, 80))` in 6 places.
// [2026-11-16 Hugo debt row 6] Default was "debug", and logger.debug is gated on
// YOY_DEBUG — so all 6 route-through sites printed NOTHING in a normal run: the
// "single owner" of this file's catch trail was a no-op in production. A catch
// that only speaks when debugging is on is a swallow. Default to "warn" (always
// emitted, one bounded line: e.message or 80 chars of String(e)); callers may
// still pass an explicit level.
function logCaught(e, tag, level = "warn") {
  logger[level](tag || "[catch]", e?.message ? e.message : String(e).slice(0, 80));
}

// Single owner: fan a scheduler message out to every non-desktop channel. Was
// the same forEach + try/catch loop copy-pasted 3x (scheduler notifyFn,
// routineAgent._telegramFn, routineAgent.init.telegramFn).
function fanOutToNonDesktop(messageHandlers, msg, tag, level) {
  messageHandlers?.forEach((handler, ch) => {
    if (ch === "desktop") return;
    try {
      handler(msg);
    } catch (e) {
      logCaught(e, tag, level);
    }
  });
}

function wireRuntimeControllers(config, dataDir) {
  // Thin orchestrator (debt row src::complexity:: CC 34 -> 0, 2026-11-18 beat).
  // Five single-owner band helpers below; bodies moved byte-verbatim from here
  // (C87 factory lineage preserved — same five try bands, same .call(this) form).
  _wireSchedulerAndRoutineAgent.call(this); // band 1: TaskScheduler + routineAgent bridge
  // [2026-11-22] band 2 removed: AutoLoop + the deep_work meta-trigger are gone (Boss: AME is the
  // autonomous-work system; a fixed loop and a 4ms "started" reply were both negative evidence).
  _wireRefineLoop.call(this); // band 3: invisible quality refinement
  _wireSmartRouter.call(this, config); // band 4: multi-preference routing + recovery timer
  _wireHealthMonitor.call(this, config, dataDir); // band 5: circuit breaker + model probe
}

// ── Band 1: TaskScheduler + routineAgent bridge (non-fatal try bands, verbatim) ──
function _wireSchedulerAndRoutineAgent() {
  // Wave 11: Initialize Task Scheduler — SINGLE scheduler architecture (Phase 1 fix)
  // FIX: Previously created a SEPARATE TaskScheduler here AND routineAgent created another.
  //       Tasks created via manage_schedule → routineAgent._scheduler, but cancel hit relay.scheduler.
  //       Now: relay.scheduler = routineAgent._scheduler (set after init below).
  //       We still create a temp scheduler for early notifyFn support before routineAgent boots.
  try {
    const { TaskScheduler } = require("../runtime/scheduler");
    this.scheduler = new TaskScheduler({
      toolExecutor: this.yar?.toolExecutor || null,
      // [FIX 2026-10-29 Hugo fuse-loop] The temp scheduler bet on being replaced
      // by routineAgent._scheduler, but when routineAgent.init is skipped
      // (dataDir not yet resolvable at this point) the swap below never runs and
      // this instance stays relay.scheduler FOREVER — unwired. Its store-watch
      // then re-arms externally-added tasks (watchdog/AME store writes) and fires
      // them with NO executionFn: recurring [fuse] tasks fell back to notifyFn
      // reminders every interval and NEVER executed (Hugo: 24 warning fires,
      // 90-minute reminder loop, 2026-10-29). Wire the executor from birth — the
      // closure resolves this._executeScheduledTask at fire time, and the swap
      // below still stops this instance when the real singleton takes over.
      executionFn: async (task) => this._executeScheduledTask(task),
      notifyFn: (msg) => {
        fanOutToNonDesktop(this.messageHandlers, msg, "[Relay] Scheduler message handler error:", "warn");
        this.broadcastToDesktop?.({ text: msg, sender: "YOY Scheduler", isAI: true, timestamp: Date.now() });
      },
    });
    this.scheduler.start();
    // Wire scheduler to YAR so it can handle SCHEDULER intents
    if (this.yar) this.yar.scheduler = this.scheduler;
    logger.debug("[Scheduler] Wave 11 Task Scheduler started");

    // ── Wire RoutineAgent infrastructure agent ─────────────────────────
    // RoutineAgent wraps TaskScheduler + adds IPC/Telegram routing.
    // Re-wire notification callbacks now that relay has broadcastToDesktop.
    try {
      const { routineAgent } = require("../runtime/routine-agent");
      routineAgent._ipcSend = (event, data) => {
        this.broadcastToDesktop?.({ ...data, routineEvent: event });
      };
      // Telegram routing: send through existing message handlers (non-desktop channels)
      routineAgent._telegramFn = (msg) => {
        fanOutToNonDesktop(this.messageHandlers, msg);
      };
      // ── FIX: Wire real ToolExecutor + ipcSend + executionFn to RoutineAgent ──
      // BUG FIX #2+3+9: Previously only passed raw executionFn, not the real ToolExecutor
      // Morning Briefing and Smart Monitor need toolExecutor.execute("brave_search", ...)
      // to actually fetch weather/news/monitor data. ipcSend delivers results to chatroom.
      // BUG FIX (May 2026): executionFn must ALWAYS be wired even if toolExecutor isn't ready yet.
      // Previously: if YAR toolExecutor wasn't ready at relay init time, routineAgent never got
      // executionFn → scheduled tasks fired silently with no output. ToolExecutor can be wired later.
      if (!routineAgent._ready) {
        const dataDir = this.yar?.toolExecutor?.dataDir || this.dataDir || null;
        if (dataDir) {
          routineAgent.init({
            dataDir,
            // FIX 2026-12-23: init() without config left routineAgent._config = null, so
            // getBriefingSlots() saw _config?.proactive === undefined -> "No slots enabled"
            // and afternoon/evening briefings never fired after a restart.
            config: this.config,
            executionFn: async (task) => this._executeScheduledTask(task),
            toolExecutor: this.yar?.toolExecutor || null,
            ipcSend: (event, data) => this.broadcastToDesktop?.({ ...data, routineEvent: event }),
            telegramFn: (msg) => {
              fanOutToNonDesktop(this.messageHandlers, msg);
            },
          });
        }
      } else if (routineAgent._ready && this.config) {
        routineAgent.setConfig(this.config);
        if (!routineAgent._scheduler?._executionFn) {
          routineAgent._scheduler?.setExecutionFn?.(async (task) => this._executeScheduledTask(task));
        }
        // Also update toolExecutor + ipcSend on hot reload
        if (this.yar?.toolExecutor && !routineAgent._toolExecutor) {
          routineAgent._toolExecutor = this.yar.toolExecutor;
          require("../runtime/routine-agent/morning-briefing").initMorningBriefing({
            config: this.config,
            executionFn: async (task) => this._executeScheduledTask(task),
          });
          // Smart Monitor rebuilt (YAR-powered) — monitors persist in config, fire through executionFn
        }
      }
      // Ensure executionFn is wired ONLY if not already set (prevents duplicate execution)
      if (
        routineAgent._ready &&
        typeof routineAgent.setExecutionFn === "function" &&
        !routineAgent._executionFnWired
      ) {
        routineAgent.setExecutionFn((task) => this._executeScheduledTask(task));
        routineAgent._executionFnWired = true; // Guard against double-wiring
      }
      // ── PHASE 1 FIX: Unify dual schedulers into ONE ──────────────────────
      // relay.scheduler (temp, created above) is replaced by routineAgent._scheduler.
      // This ensures create/cancel/list all hit the SAME instance.
      // Tasks created via manage_schedule → routineAgent._scheduler → same as relay.scheduler
      if (routineAgent._scheduler && routineAgent._scheduler !== this.scheduler) {
        // Stop the temp scheduler — its tasks are empty, it was just for early notifyFn
        try {
          this.scheduler?.stop?.();
        } catch (e) { logCaught(e, "[Scheduler] temp stop failed (non-fatal)"); }
        // Replace with the real singleton scheduler
        this.scheduler = routineAgent._scheduler;
        // Wire YAR's toolExecutor if not already
        if (this.yar?.toolExecutor && !this.scheduler._toolExecutor) {
          this.scheduler._toolExecutor = this.yar.toolExecutor;
        }
        logger.debug("[Scheduler] Unified: relay.scheduler === routineAgent._scheduler");
      }
      // ── AME (G11): mission unit-runner + boot-resume ──────────────────
      // The MissionHost is attached inside routineAgent.init(); here we
      // supply the YAR-powered per-unit worker so a `kind:"mission"` task
      // actually executes each unit, then resume any ACTIVE mission so a
      // restart never strands a chain. Non-fatal by design.
      try {
        if (routineAgent._missionHost && !routineAgent._missionRunner) {
          routineAgent.setMissionRunner((unit, ctx) => this._runMissionUnit(unit, ctx));
          // [FIX 2026-10-29 Mini2 reboot-stampede] After a machine restart both
          // agents on the box resume their AME chains in the same second; two
          // parallel mission lanes hit the SAME provider key at once and burst
          // 429 ("Rate limit reached") — the user's first post-reboot message
          // died as an empty bubble (Boss: "Fay/Eric completely unresponsive",
          // 13:24). Stagger boot-resume by a per-instance jitter so co-located
          // agents re-enter at different seconds.
          const _resumeDelay = 15000 + Math.floor(Math.random() * 45000); // 15–60s
          setTimeout(() => {
            try {
              const kicked = routineAgent.resumeMissions();
              if (kicked && kicked.length) logger.debug(`[AME] Boot-resumed ${kicked.length} active mission(s) (jittered +${_resumeDelay}ms)`);
            } catch (_rm) { logger.debug("[AME] Boot-resume after jitter failed (non-fatal):", _rm && _rm.message); }
          }, _resumeDelay);
        }
      } catch (ame) {
        logger.debug("[AME] Mission wiring error (non-fatal):", ame.message);
      }
      logger.debug("[RoutineAgent] Notification bridge wired");
    } catch (re) {
      logger.debug("[RoutineAgent] Bridge wiring error (non-fatal):", re.message);
    }
  } catch (e) {
    logger.debug("[Scheduler] Init error (non-fatal):", e.message);
    this.scheduler = null;
  }
}


// ── Band 3: RefineLoop quality refinement (verbatim) ──
function _wireRefineLoop() {
  // -- RefineLoop -- Invisible Quality Refinement (Phase 2) --
  // Wraps YAR.run() with automatic quality evaluation + silent refinement.
  // Simple tasks pass straight through (zero overhead). Complex tasks get
  // evaluated and refined silently -- user just gets better results.
  // Phase 2: + Verifier + Reflection + Checkpoint + Stream replacement
  try {
    const { RefineLoop } = require("../runtime/loop-engine");
    this.refineLoop = new RefineLoop({
      yar: this.yar,
      config: this.config,
      onStatus: (status) => {
        try {
          const wins = BrowserWindow.getAllWindows?.() || [];
          if (wins.length > 0 && status.status === "refining") {
            wins[0].webContents.send("refine-status", {
              status: status.status,
              pass: status.pass,
              issues: status.issues,
              timestamp: status.timestamp,
            });
          }
        } catch (_) { logCaught(_); }
      },
      onReplaceStream: (data) => {
        try {
          const wins = BrowserWindow.getAllWindows?.() || [];
          if (wins.length > 0) {
            wins[0].webContents.send("stream-replace", {
              content: data.content,
              passes: data.passes,
              score: data.score,
              refined: data.refined,
              timestamp: Date.now(),
            });
          }
        } catch (_) { logCaught(_); }
      },
      dataDir: this.dataDir,
      repoDir: require("path").resolve(__dirname, "..", ".."),
    });
    logger.debug("[RefineLoop] Invisible quality refinement initialized (Phase 2)");
  } catch (rlErr) {
    this.refineLoop = null;
    logger.debug("[RefineLoop] Init skipped:", rlErr.message);
  }
}

// ── Band 4: SmartRouter (verbatim) ──
function _wireSmartRouter(config) {
  try {
    const { SmartRouter } = require("./smart-router");
    this.smartRouter = new SmartRouter();
    // Wire recovery timer: every recheckIntervalMs, check if degraded routes are ready to retry
    const recheckMs = config?.routing?.recheckIntervalMs || 3 * 60 * 1000;
    this.smartRouter.startRecoveryTimer((degradedKeys) => {
      logger.debug("[SmartRouter] 🔄 Recovery window - routes eligible for retry:", degradedKeys.join(", "));
      // Next message will automatically pick up recovered preferred route via resolve()
    }, recheckMs);
    logger.debug("[Chatroom] SmartRouter initialized - multi-preference routing active");
  } catch (e) {
    logger.debug("[Chatroom] Smart Router not available:", e.message);
    this.smartRouter = null;
  }
}

// ── Band 5: APIHealthMonitor + model-availability probe (verbatim) ──
function _wireHealthMonitor(config, dataDir) {
  // Initialize API Health Monitor — background health checking with circuit breaker
  try {
    const { APIHealthMonitor } = require("../runtime/sdk/api-health-monitor");
    this.healthMonitor = new APIHealthMonitor({ dataDir: dataDir, apiKeys: config.apiKeys || [] });
    this.healthMonitor.on("health-change", (keyId, health) => {
      this._notifyDesktop("api-health-change", { keyId, health });
      // Send directly on api-health-change channel for preload bridge
      try {
        const w = BrowserWindow.getAllWindows?.();
        if (w?.[0]) w[0].webContents.send("api-health-change", { keyId, health });
      } catch (e) { logCaught(e); }
    });
    this.healthMonitor.start(config.apiKeys);
    // 2026-09-18 (Brian, P1): unify circuit-breaker state with routing. SmartRouter
    // now sinks keys the monitor marked DEAD (active cooldown) to the end of the
    // order instead of burning a user turn on a key already known to be dead.
    if (this.smartRouter && typeof this.smartRouter.setHealthMonitor === "function") {
      this.smartRouter.setHealthMonitor(this.healthMonitor);
    }
    logger.debug("[Chatroom] API Health Monitor initialized — background health checks active");

    // 2026-09-18 (Brian, P2): daily FREE model-availability probe. The registry only
    // refreshes weekly, so a retired/renamed model id could stay routable for up to 7
    // days (each attempt burning a user turn on a 404). This calls each provider's free
    // GET /models endpoint once a day and reports drift, so detection drops to <= 24h.
    // Zero token cost; throttled internally; never throws into the startup path.
    try {
      const { scheduleModelAvailabilityProbe } = require("../runtime/sdk/model-availability-probe");
      scheduleModelAvailabilityProbe({
        dataDir: dataDir,
        log: logger,
        getKeys: () => (this.config && this.config.apiKeys) || [],
      });
      logger.debug("[Chatroom] Daily model-availability probe scheduled (free /models, zero tokens)");
    } catch (e) {
      logger.debug("[Chatroom] Model-availability probe not scheduled:", e && e.message);
    }

    // 2026-12-09 (Boss directive): background revival probe for PARKED keys.
    // A key parked by a plan cap used to be revived by selection — once per window
    // it was handed to the user's real turn, so a still-dead key cost the user a
    // failed cascade slot. Now a background scan sends a 1-token request instead:
    // quota back → key returns to normal selection at its own priority; still dead →
    // stays parked and the user's turn never touches it. Never throws into startup.
    try {
      const { startParkedKeyProbe } = require("../runtime/sdk/parked-key-probe");
      startParkedKeyProbe();
      logger.debug("[Chatroom] Parked-key revival probe scheduled (background, 1-token requests)");
    } catch (e) {
      logger.debug("[Chatroom] Parked-key probe not scheduled:", e && e.message);
    }
  } catch (e) {
    logger.debug("[Chatroom] API Health Monitor not available:", e.message);
    this.healthMonitor = null;
  }
}

module.exports = { wireRuntimeControllers };