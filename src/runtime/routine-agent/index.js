const logger = require("../logger.js");
const { tryRequire } = require("../util/optional-module");
/**
 * YOY RoutineAgent Service
 * Infrastructure Layer — always-on, owns ALL scheduling for the agent team.
 *
 * Wraps the existing TaskScheduler (src/runtime/scheduler/index.js) and:
 *  1. Exposes clean SDK tool interfaces (schedule_task, cancel_task, list_tasks)
 *  2. Adds ToolLoopAgent executor for AI-powered recurring tasks
 *  3. Routes notifications through IPC → renderer + Telegram
 *  4. Enforces safeguards: maxSpawnDepth=1, taskTimeoutMs=600,000 (10 min overall — no per-step limit)
 *
 * CRITICAL DESIGN RULES:
 *  - SCHEDULING = lightweight tool (JSON write only, sub-10ms, no LLM)
 *  - EXECUTION = autonomous background (fires independently)
 *  - RoutineAgent CANNOT spawn sub-agents (maxSpawnDepth enforced)
 */

const { TaskScheduler } = require("../scheduler");

// ProactiveTick removed — see git history for the old module.

/**
 * loadOptional — single owner for optional sibling FEATURE modules (briefing /
 * monitor). A missing module degrades to no-ops instead of crashing the agent,
 * but the degradation stays OBSERVABLE: the three former catch blocks logged
 * only under global.YOY_DEBUG, so in production a dead feature module was
 * indistinguishable from a healthy one. Returns the module itself on success
 * (absent keys stay undefined, exactly as the old destructuring produced) and
 * the caller's defaults when the require throws.
 */
function loadOptional(relPath, defaults) {
  // One owner decides what "optional" means (runtime/util/optional-module) — the caller still gets its defaults.
  const mod = tryRequire(relPath, undefined);
  if (mod === undefined) {
    logger.warn(`[RoutineAgent] optional module ${relPath} unavailable — feature disabled`);
    return defaults;
  }
  return mod;
}

const getLastBriefingTime = () => null;
const {
  initMorningBriefing, updateBriefingConfig, shutdown: stopMorningBriefing,
  triggerMorningBriefing: generateAndDeliverBriefing,
  getMorningBriefingStatus: isMorningBriefingEnabled,
} = loadOptional("./morning-briefing", {
  initMorningBriefing: () => {}, updateBriefingConfig: () => {}, shutdown: () => {},
  triggerMorningBriefing: async () => {}, getMorningBriefingStatus: () => false,
});

// [P1-a] Weekly Learning Briefing — closes the learning loop
const {
  initWeeklyBriefing, updateWeeklyBriefingConfig, shutdown: stopWeeklyBriefing,
  triggerWeeklyBriefing: triggerWeeklyBriefingFn,
  getWeeklyBriefingStatus: getWeeklyBriefingStatusFn,
} = loadOptional("./weekly-briefing", {
  initWeeklyBriefing: () => {}, updateWeeklyBriefingConfig: () => {}, shutdown: () => {},
  triggerWeeklyBriefing: async () => {}, getWeeklyBriefingStatus: () => ({}),
});

const {
  initSmartMonitor, stopSmartMonitor, updateMonitorConfig,
  addMonitor, removeMonitor, toggleMonitor,
  listMonitors: smartListMonitors, getSmartMonitorStatus, cleanupExpired,
} = loadOptional("./smart-monitor", {
  initSmartMonitor: () => {}, stopSmartMonitor: () => {}, updateMonitorConfig: () => {},
  addMonitor: () => {}, removeMonitor: () => {}, toggleMonitor: () => {},
  listMonitors: () => [], getSmartMonitorStatus: () => ({}), cleanupExpired: () => {},
});
const { getPath } = require("../paths"); // canonical path map

/**
 * _resolveDataDir — single owner for the dataDir resolution ternary chain:
 * caller-passed `profile/tasks` absolute dirs pass through untouched; any
 * other value maps through the canonical path table; undefined stays
 * undefined (scheduler-level default).
 */
function _resolveDataDir(dataDir) {
  if (!dataDir) return undefined;
  return dataDir.includes("profile/tasks") ? dataDir : getPath("tasks", dataDir);
}

// ── RoutineAgent class ────────────────────────────────────────────────────────

class RoutineAgent {
  constructor() {
    this._scheduler = null;
    this._ready = false;
    this._ipcSend = null; // fn(event, data) → sends IPC to renderer
    this._telegramFn = null; // fn(message) → sends to Telegram
    this._running = 0; // active execution count
    // ── AME (G11) — Autonomous Mission Engine wiring ──────────────────────
    this._missionHost = null; // MissionHost bound to this._scheduler
    this._missionRunner = null; // (unit, ctx) => {status,result,reason} worker
    this._rawExecutionFn = null; // unwrapped executor (mission wrap is derived)
  }

  // ── Init ──────────────────────────────────────────────────────────────────

  init({ dataDir, ipcSend, telegramFn, config, executionFn, toolExecutor } = {}) {
    // FIX: Support re-initialization with different dataDir
    // ROOT CAUSE: The old `if (this._ready) return` guard meant only the FIRST
    // agent to initialize (e.g. David) got a working scheduler. Brian and Eric
    // silently got a no-op init → tasks never saved to their data directories.
    // Now: if already ready AND same dataDir → just update references and return
    //       if already ready AND different dataDir → re-init with new dataDir
    const resolvedDataDir = _resolveDataDir(dataDir);

    if (this._ready) {
      if (this._dataDir === resolvedDataDir) {
        // Same agent re-initing — just update references
        this._refreshRefs({ ipcSend, telegramFn, config, toolExecutor, executionFn });
        return;
      }
      // Different dataDir → tear down old scheduler and re-init
      logger.debug("[RoutineAgent] Re-initializing with new dataDir: " + resolvedDataDir);
      this._teardownScheduler();
    }

    this._dataDir = resolvedDataDir;
    this._ipcSend = ipcSend || null;
    this._telegramFn = telegramFn || null;
    this._config = config || null;
    this._toolExecutor = toolExecutor || null;

    // Boot the underlying TaskScheduler with our notify bridge
    this._scheduler = new TaskScheduler({
      dataDir: resolvedDataDir,
      notifyFn: (message) => this._notify(message, "normal"),
      executionFn: executionFn || null,
      // SmartMonitor is the live monitor backend; noop fallback has 0 params, real addMonitor(opts) has 1
      smartMonitorAdd: typeof addMonitor === "function" && addMonitor.length === 1 ? addMonitor : null,
    });

    this._scheduler.start();
    this._ready = true;

    // ── Feature wiring (each block is single-owner + non-fatal by contract):
    // a failure attaching any subsystem must never stop normal scheduling. ────
    this._attachMissionSupport(executionFn, resolvedDataDir);
    this._attachNightShift(resolvedDataDir);
    this._wireMorningBriefing(executionFn);
    this._wireWeeklyBriefing(executionFn, dataDir);
    this._wireSmartMonitor(executionFn);

    logger.debug("[RoutineAgent] ✅ Always-on scheduler started");
  }

  /** Same-dataDir re-init: refresh only the references the caller supplied. */
  _refreshRefs({ ipcSend, telegramFn, config, toolExecutor, executionFn } = {}) {
    if (ipcSend) this._ipcSend = ipcSend;
    if (telegramFn) this._telegramFn = telegramFn;
    if (config) this._config = config;
    if (toolExecutor) this._toolExecutor = toolExecutor;
    if (executionFn && this._scheduler) this._scheduler._executionFn = executionFn;
  }

  /** Different-dataDir re-init: best-effort stop of the previous scheduler. */
  _teardownScheduler() {
    if (!this._scheduler) return;
    try {
      this._scheduler.stop();
    } catch (e) {
      logger.warn("[RoutineAgent] scheduler.stop() failed during re-init: " + (e?.message || e));
    }
  }

  /**
   * AME (G11): attach autonomous mission support to the live scheduler.
   * Binds the Autonomous Mission Engine's event-driven completion chain to
   * THIS scheduler so a `kind:"mission"` task self-drives to completion
   * (telegram/desktop zero hand-holding). Non-fatal: a failure here must
   * never stop normal task scheduling.
   */
  _attachMissionSupport(executionFn, resolvedDataDir) {
    try {
      const { installMissionSupport } = require("../ame/runtime-bridge");
      const { missionsDirFor } = require("../ame/reentry-inject");
      const missionsDir = resolvedDataDir ? missionsDirFor(resolvedDataDir) : null;
      this._missionHost = installMissionSupport(this._scheduler, {
        missionsDir,
        getRun: () => this._missionRunner,
        // [2026-10-26, Boss directive] mission progress must reach Telegram too,
        // not just the local chat UI. 'normal' priority = IPC-only — agents
        // running AME missions looked "hidden" from every communication app:
        // the only external trace was the LLM's own per-fire reply. Progress
        // lines are already noise-gated (formatHeartbeat fires only on genuine
        // unit completion / count advance; terminal states have their own
        // one-liners), so 'proactive' (IPC + Telegram) is safe here.
        notify: (m) => this._notify(m, "proactive"),
      });
      // If an executor was supplied at init, wrap it now so mission routing is
      // live from the first tick (setExecutionFn may run later — it re-wraps).
      this._rawExecutionFn = executionFn || this._rawExecutionFn || null;
      this._applyMissionWrapping();
      logger.debug("[RoutineAgent] ✅ AME mission support attached (G11)");
    } catch (e) {
      console.warn("[RoutineAgent] AME attach error (non-fatal):", e && e.message);
    }
  }

  /**
   * NightShift (U1, m-mvwmqblg): overnight offer → confirm → chain → Daybreak.
   * Boss directives: 2026-10-30 "你瞓覺嗰 8 個鐘，變成有產出嘅 8 個鐘。"
   *                  2026-11-01 03:43 "Set ame auto keep pushing the progress please"
   * Same non-fatal idiom as AME above: a failure here must never stop
   * normal task scheduling. Daybreak/offer deliver via 'proactive'
   * (IPC + Telegram — Boss directive 2026-10-26).
   */
  _attachNightShift(resolvedDataDir) {
    try {
      const { installNightShift } = require("../nightshift/runtime-wiring");
      const projectsDir = resolvedDataDir
        ? require("path").join(require("../paths").getPath("workspace", resolvedDataDir), "projects")
        : null;
      installNightShift(this, { projectsDir });
    } catch (e) {
      console.warn("[RoutineAgent] NightShift attach error (non-fatal):", e && e.message);
    }
  }

  /**
   * Wire Morning Briefing — reads proactive config for enabled features
   * (email, calendar, weather, news). Self-schedules at the user configured
   * time. Only runs if explicitly enabled.
   */
  _wireMorningBriefing(executionFn) {
    try {
      initMorningBriefing({
        config: this._config,
        executionFn: executionFn || null,
      });
      logger.debug("[RoutineAgent] ✅ Morning Briefing engine initialized");
    } catch (e) {
      console.warn("[RoutineAgent] Morning Briefing init error (non-fatal):", e.message);
    }
  }

  /** [P1-a] Wire Weekly Learning Briefing — Monday 09:00 digest of daily logs + lessons → dci/briefings/YYYY-Www.md */
  _wireWeeklyBriefing(executionFn, dataDir) {
    try {
      initWeeklyBriefing({
        config: this._config,
        executionFn: executionFn || null,
        dataDir: dataDir || null,
      });
      logger.debug("[RoutineAgent] ✅ Weekly Learning Briefing initialized (P1-a)");
    } catch (e) {
      console.warn("[RoutineAgent] Weekly Briefing init error (non-fatal):", e.message);
    }
  }

  /**
   * Wire Smart Monitor — background monitor runner. Runs monitors created
   * from Proactive AI tab UI. Checks at configured intervals, evaluates
   * conditions, delivers alerts via IPC + Telegram. Respects notification
   * budget and quiet hours.
   */
  _wireSmartMonitor(executionFn) {
    try {
      initSmartMonitor({
        config: this._config,
        routineAgent: this,
        toolExecutor: this._toolExecutor || executionFn || null,
        ipcSend: this._ipcSend,
        saveFn: () => this._persistProactiveConfig(),
      });
      logger.debug("[RoutineAgent] ✅ Smart Monitor runner initialized");
    } catch (e) {
      console.warn("[RoutineAgent] Smart Monitor init error (non-fatal):", e.message);
    }
  }

  // ── SDK Tool: schedule_task ───────────────────────────────────────────────

  /**
   * Schedule a task. Called by the main agent via the schedule_task tool.
   * Lightweight — just registers the task, returns immediately.
   *
   * @param {string} task  — natural language task description
   * @param {string} when  — "in 20 minutes", "every day at 9am", "tomorrow at 3pm"
   * @returns {{ taskId, scheduledFor, type, humanWhen }}
   */
  scheduleTask(task, when, prompt) {
    if (!this._ready) return { error: "RoutineAgent not initialized" };

    const combined = `${when} ${task}`;
    const result = this._scheduler.parseAndSchedule(combined);

    // Use the task THIS call created: store.getTasks()[-1] points at an unrelated
    // old task when parsing produced none.
    const newTaskId = result?.task?.id || null;
    if (!newTaskId) {
      logger.warn(`[RoutineAgent] Schedule parse failed for when="${when}" task="${task.slice(0, 50)}"`);
      return {
        taskId: null,
        type: "unknown",
        scheduledFor: null,
        humanWhen: when,
        error: `Could not parse a schedule from "${when}". Try "in 20 minutes", "every day at 9am", or "every Monday at 9am".`,
        message: result?.content || "",
      };
    }
    const tasks = this._scheduler.store.getTasks?.() || [];
    const latest = tasks.find((t) => t.id === newTaskId) || null;
    // Store LLM-crafted rich prompt on the task for YAR.run() execution
    // BUG FIX: Re-arm the timer AFTER storing the prompt so the closure
    // captures the full task object including the rich prompt.
    // Without this, the timer fires with the original task (no prompt),
    // and the LLM receives the raw scheduling message instead.
    if (prompt && newTaskId) {
      try {
        this._scheduler.store.updateTask(newTaskId, { prompt });
        // Re-arm timer AFTER storing prompt so closure captures the full task (including prompt)
        const updated = this._scheduler.store.getTasks().find((t) => t.id === newTaskId);
        if (updated) {
          if (this._scheduler._timers.has(updated.id)) {
            clearTimeout(this._scheduler._timers.get(updated.id));
          }
          if (updated.type === "recurring" && updated.active) {
            this._scheduler._armRecurring(updated);
          } else if (updated.type === "one-shot" && updated.status === "PENDING") {
            // FIX: Also re-arm one-shot timers so they capture the rich prompt
            this._scheduler._armOneShot(updated);
          }
        }
      } catch (_) {
        if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
      }
    }
    const taskId = newTaskId;

    logger.debug(`[RoutineAgent] 📅 Scheduled: "${task.slice(0, 60)}" | when: "${when}" | id: ${taskId}`);

    return {
      taskId,
      type: latest?.type || "one-shot",
      scheduledFor: latest?.fireAt
        ? new Date(latest.fireAt).toISOString()
        : latest?.nextFireAt
          ? new Date(latest.nextFireAt).toISOString()
          : when,
      humanWhen: when,
      message: result?.content || `Task scheduled: "${task}"`,
    };
  }

  // ── SDK Tool: cancel_task ─────────────────────────────────────────────────

  /**
   * Cancel a scheduled task by ID.
   * @param {string} taskId
   */
  cancelTask(taskId) {
    // P3-31: explicit success:false — callers that check `r.success === false`
    // (scheduler-tools, SDK tool) otherwise mis-read a bare { error } object.
    if (!this._ready) return { success: false, error: "RoutineAgent not initialized" };
    try {
      // Propagate the scheduler's result: it returns {success:false} for unknown
      // ids, and reporting success there caused a false-success bug.
      //
      // A bare "Task not found: <id>" is a dead end — the caller cannot tell a
      // wrong id from one already gone, so it retries into a white turn. The
      // failure must say WHY, list live ids, and name the next call.
      const result = this._scheduler.cancelTask(taskId);
      if (result && result.success === false) {
        return {
          success: false,
          error: this._cancelNotFoundMessage(taskId),
          taskId,
          reason: "not_found",
          activeIds: this._liveTaskIds(),
        };
      }
      return result?.kind ? { success: true, taskId, kind: result.kind } : { success: true, taskId };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  /**
   * Ids of every task/monitor the store still holds. Best-effort: a broken
   * store must never turn a cancel failure into a thrown error.
   * @returns {string[]}
   */
  _liveTaskIds() {
    try {
      const all = this._scheduler.listAll() || {};
      return [...(all.tasks || []).map((t) => t.id), ...(all.monitors || []).map((m) => m.id)].filter(Boolean);
    } catch (_e) {
      return [];
    }
  }

  /**
   * Actionable copy for a cancel that matched nothing.
   * @param {string} taskId
   */
  _cancelNotFoundMessage(taskId) {
    const live = this._liveTaskIds();
    const shown = live.slice(0, 10).join(", ");
    const more = live.length > 10 ? ` (+${live.length - 10} more)` : "";
    return (
      `Task not found: ${taskId} — it is no longer scheduled (it already fired, expired, or was cancelled, possibly by the user). ` +
      `Do NOT retry this id. ` +
      (live.length ? `Currently scheduled ids: ${shown}${more}. ` : `No tasks are scheduled right now. `) +
      `Call manage_schedule {"action":"list"} to confirm before cancelling anything else.`
    );
  }

  // ── SDK Tool: list_tasks ──────────────────────────────────────────────────

  /**
   * List all scheduled tasks.
   * @param {string} [filter] — "pending" | "done" | "all" | "monitors"
   */
  listTasks(filter = "pending") {
    if (!this._ready) return { tasks: [], monitors: [], total: 0 };

    const all = this._scheduler.listAll();
    const tasks =
      filter === "all"
        ? all.tasks
        : filter === "done"
          ? all.tasks.filter((t) => t.status === "DONE")
          : all.tasks.filter((t) => t.status !== "DONE");
    const monitors = all.monitors || [];

    return {
      tasks: tasks.map((t) => ({
        id: t.id,
        type: t.type,
        message: t.message,
        status: t.status,
        fireAt: t.fireAt ? new Date(t.fireAt).toISOString() : null,
        nextFireAt: t.nextFireAt ? new Date(t.nextFireAt).toISOString() : null,
        intervalMs: t.intervalMs || null,
        timeOfDay: t.timeOfDay || null,
        active: t.active !== undefined ? t.active : t.status !== "DONE",
        createdAt: t.createdAt ? new Date(t.createdAt).toISOString() : null,
        fireCount: t.fireCount || 0,
      })),
      monitors: monitors.map((m) => ({
        id: m.id,
        name: m.name,
        intervalMin: m.intervalMin,
        lastRun: m.lastRun ? new Date(m.lastRun).toISOString() : null,
      })),
      total: tasks.length + monitors.length,
    };
  }

  // ── SDK Tool: run_task_now ────────────────────────────────────────────────

  /**
   * Manually trigger a scheduled task immediately.
   */
  runTaskNow(taskId) {
    if (!this._ready) return { error: "RoutineAgent not initialized" };
    const tasks = this._scheduler.store.getTasks?.() || [];
    const task = tasks.find((t) => t.id === taskId);
    if (!task) return { error: `Task ${taskId} not found` };
    this._notify(task.message || `Task ${taskId} triggered manually`);
    return { success: true, taskId, message: task.message };
  }

  // ── Notification routing ──────────────────────────────────────────────────

  /**
   * Route a notification through available channels.
   *
   * @param {string} message  — notification content
   * @param {string} priority — routing behaviour:
   *   'proactive' → IPC (chat UI) + Telegram push  (AI-initiated, user didn't ask)
   *   'normal'    → IPC (chat UI) only              (response to something expected)
   *   'system'    → console log only                (internal ops, midnight review)
   */
  _notify(message, priority = "normal") {
    const tag = priority === "proactive" ? "🔔 PROACTIVE" : priority === "system" ? "⚙️  SYSTEM" : "📢 NOTIFY";
    logger.debug(`[RoutineAgent] ${tag}: "${(message || "").slice(0, 80)}"`);

    // System-level notifications: log only, no user interruption
    if (priority === "system") return;

    // Channel 1: IPC → YOY chat UI (all non-system notifications)
    if (this._ipcSend) {
      try {
        this._ipcSend("routine-agent-notify", {
          text: message,
          sender: "YOY",
          isAI: true,
          priority,
          timestamp: Date.now(),
        });
      } catch (e) {
        logger.debug("[RoutineAgent] IPC notify error:", e.message);
      }
    }

    // Channel 2: Telegram — only for proactive (AI-initiated) notifications
    // Normal/expected task notifications stay in the app UI only
    if (priority === "proactive" && this._telegramFn) {
      try {
        this._telegramFn(message);
      } catch (e) {
        logger.debug("[RoutineAgent] Telegram notify error:", e.message);
      }
    }
  }

  // ── Status ────────────────────────────────────────────────────────────────
  // ── Execution ─────────────────────────────────────────────────────────────

  /**
   * Wire executionFn after init — called from relay.js when the scheduler
   * has already been initialised but needs the actual task executor connected.
   */
  setExecutionFn(fn) {
    if (typeof fn !== "function") return;
    this._rawExecutionFn = fn;
    // AME (G11): if a mission host is attached, wrap the executor so
    // `kind:"mission"` tasks route to the autonomous chain instead of the
    // one-shot LLM path. Non-mission tasks fall through unchanged.
    if (this._missionHost) {
      this._applyMissionWrapping();
    } else {
      this._executionFn = fn;
      if (this._scheduler) this._scheduler._executionFn = fn;
    }
  }

  /**
   * AME (G11): wrap the scheduler's executionFn so mission-kind tasks route to
   * the attached MissionHost while every other task uses the raw one-shot path.
   * Idempotent — always wraps the RAW executor, never a previously-wrapped one.
   * @private
   */
  _applyMissionWrapping() {
    if (!this._missionHost || !this._scheduler) return;
    const raw = this._rawExecutionFn || this._scheduler._executionFn;
    if (typeof raw !== "function") return;
    try {
      const { createMissionAwareExecutionFn } = require("../ame/runtime-bridge");
      const wrapped = createMissionAwareExecutionFn({ original: raw, host: this._missionHost });
      this._scheduler._executionFn = wrapped;
      this._executionFn = wrapped;
    } catch (e) {
      console.warn("[RoutineAgent] AME executionFn wrap error (non-fatal):", e && e.message);
    }
  }

  /**
   * AME (G11): supply the per-unit worker the mission host calls to execute one
   * unit. Contract: (unit, ctx) => { status, result, reason } where status ∈
   * done|review|blocked|parked|failed (normalised by UnitExecutor).
   */
  setMissionRunner(fn) {
    if (typeof fn === "function") this._missionRunner = fn;
  }

  /**
   * AME (G11): boot-resume every ACTIVE mission through the attached host.
   * Called by relay.js AFTER setMissionRunner() so the worker is available.
   * @returns {Array<{missionId:string, promise:Promise}>}
   */
  resumeMissions() {
    if (!this._missionHost) return [];
    try {
      const { resumeActiveMissions } = require("../ame/runtime-bridge");
      const kicked = resumeActiveMissions(this._missionHost, {
        missionsDir: this._missionHost.missionsDir,
        getRun: () => this._missionRunner,
      });
      if (kicked && kicked.length) logger.debug(`[RoutineAgent] ✅ AME resumed ${kicked.length} active mission(s)`);
      return kicked || [];
    } catch (e) {
      console.warn("[RoutineAgent] AME resume error (non-fatal):", e && e.message);
      return [];
    }
  }

  status() {
    if (!this._ready) return { ready: false };
    const { tasks, monitors } = this._scheduler.listAll();
    return {
      ready: true,
      pendingTasks: tasks.filter((t) => t.status !== "DONE").length,
      monitors: monitors.length,
      activeExecutions: this._running,
      morningBriefingEnabled: isMorningBriefingEnabled(),
      morningBriefingLastDelivered: getLastBriefingTime(),
      smartMonitorStatus: getSmartMonitorStatus(),
    };
  }

  /**
   * Update config after RoutineAgent.init() — called from relay.js
   * when config becomes available post-startup, and from main.js on every
   * save-config event so the toggle takes effect immediately (no restart needed).
   */
  setConfig(config) {
    this._config = config;

    // ── Update Smart Monitor config ──────────────────────────────────────────
    try {
      const oldProactiveEnabled = this._config?.proactive?.enabled;
      const newProactiveEnabled = config?.proactive?.enabled;
      updateMonitorConfig(config);
      if (oldProactiveEnabled && !newProactiveEnabled) {
        stopSmartMonitor();
        logger.debug("[RoutineAgent] 🔴 Smart Monitor stopped — proactive disabled");
      } else if (!oldProactiveEnabled && newProactiveEnabled) {
        logger.debug("[RoutineAgent] 🟢 Smart Monitor started — proactive enabled");
      }
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }

    // ── Update Morning Briefing config ────────────────────────────────────
    try {
      const oldBriefEnabled = this._config?.proactive?.morningBrief?.enabled;
      const newBriefEnabled = config?.proactive?.morningBrief?.enabled;
      updateBriefingConfig(config);
      if (oldBriefEnabled && !newBriefEnabled) {
        stopMorningBriefing();
        logger.debug("[RoutineAgent] 🔴 Morning Briefing disabled by user");
      } else if (!oldBriefEnabled && newBriefEnabled) {
        logger.debug("[RoutineAgent] 🟢 Morning Briefing enabled by user");
      }
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }
  }

  // ── Phase 3: Task Templates ──────────────────────────────────────────────

  /**
   * Pre-defined task templates for common scheduling patterns.
   * Users can quick-create tasks via template name.
   */
  static get TEMPLATES() {
    return {
      "git-backup": {
        name: "Daily Git Backup",
        description: "Pull latest main branch from GitHub for backup",
        schedule: "every day at 3am",
        task: "Pull latest main branch from GitHub for backup",
        category: "devops",
      },
      "morning-briefing": {
        name: "Morning Briefing",
        description: "Get a summary of weather, news, and calendar for the day",
        schedule: "every day at 8am",
        task: "Check weather in Sydney, top 3 news headlines, and today's schedule summary",
        category: "productivity",
      },
      "price-monitor": {
        name: "Price Monitor",
        description: "Monitor a product price and alert when it drops",
        schedule: "every 4 hours",
        task: "Check price of monitored product and alert if changed",
        category: "shopping",
      },
      "health-check": {
        name: "System Health Check",
        description: "Check system health, disk space, memory usage",
        schedule: "every day at 6am",
        task: "Run system health check and report disk, memory, and service status",
        category: "system",
      },
      // [Wave 10 Cleanup] Removed: research-curator routine — replaced by manage_schedule
      "end-of-day": {
        name: "End of Day Summary",
        description: "Summarize what was accomplished today",
        schedule: "every day at 8pm",
        task: "Generate end-of-day summary of tasks completed, meetings, and tomorrow's priorities",
        category: "productivity",
      },
    };
  }

  /**
   * Create a task from a template.
   * @param {string} templateName - Key from TEMPLATES
   * @param {object} overrides - Optional overrides for task, schedule, etc.
   */
  createFromTemplate(templateName, overrides = {}) {
    const template = RoutineAgent.TEMPLATES[templateName];
    if (!template) {
      return {
        error: "Unknown template: " + templateName + ". Available: " + Object.keys(RoutineAgent.TEMPLATES).join(", "),
      };
    }

    const task = overrides.task || template.task;
    const schedule = overrides.schedule || template.schedule;

    const result = this.scheduleTask(task, schedule);
    return {
      ...result,
      template: templateName,
      category: template.category,
      description: template.description,
    };
  }

  /**
   * List available task templates.
   */
  listTemplates() {
    return Object.entries(RoutineAgent.TEMPLATES).map(([key, t]) => ({
      key,
      name: t.name,
      description: t.description,
      schedule: t.schedule,
      category: t.category,
    }));
  }

  // ── [u273] execution-history/health family — lifted byte-verbatim into ./index-history.js ──
  // getExecutionHistory + getHealthReport live in the part file; bound onto the prototype below.

  // ── Morning Briefing manual trigger ───────────────────────────────────────

  /**
   * Manually trigger a morning briefing (from Proactive AI tab).
   * @returns {Promise<{ success: boolean, briefing?: string, reason?: string }>}
   */
  async triggerMorningBriefing() {
    if (!this._ready) return { success: false, reason: "RoutineAgent not initialized" };
    return await generateAndDeliverBriefing(true); // manual = true, skip dedup/quiet hours
  }

  // ── Smart Monitor IPC bridge methods ────────────────────────────────────────

  addSmartMonitor(opts) {
    return addMonitor(opts);
  }

  removeSmartMonitor(id) {
    return removeMonitor(id);
  }

  toggleSmartMonitor(id, active) {
    return toggleMonitor(id, active);
  }

  listSmartMonitors() {
    return smartListMonitors();
  }

  getSmartMonitorStatus() {
    return getSmartMonitorStatus();
  }

  cleanupExpiredMonitors() {
    return cleanupExpired();
  }

  _persistProactiveConfig() {
    try {
      const fs = require("fs");
      const configPath = getPath("config");
      if (configPath && fs.existsSync(configPath)) {
        const fullConfig = JSON.parse(fs.readFileSync(configPath, "utf8"));
        if (!fullConfig.proactive) fullConfig.proactive = {};
        fullConfig.proactive.monitors = this._config?.proactive?.monitors || [];
        fullConfig.proactive.notifications = this._config?.proactive?.notifications || {};
        require("../util/atomic-write").writeJsonAtomicSync(configPath, fullConfig);
      }
    } catch (e) {
      logger.debug("[RoutineAgent] Proactive config persist error:", e.message);
    }
  }

  // ── Expose raw scheduler for relay.js backward compat ────────────────────
  get scheduler() {
    return this._scheduler;
  }
}
// ── [u273] execution-history/health wiring — part functions become class methods ──
Object.assign(RoutineAgent.prototype, require("./index-history.js"));

// ── Singleton export ──────────────────────────────────────────────────────────
const routineAgent = new RoutineAgent();
module.exports = { routineAgent };
