/**
 * Scheduler Tools Mixin — RoutineAgent backed
 * Extracted from tool-executor.js — Wave 3 split phase 2
 * Methods: _executeScheduledTask, _scheduleTask, _listScheduled,
 *          _cancelScheduled, _cancelAllScheduled
 */

let logger;
try {
  logger = require("../runtime/logger");
} catch (e) {
  /* intentional fallback: console is the degradation path when logger cannot load */ logger = console;
}
// Single owner for swallowed scheduler log failures (debt beat 2026-11-14T13:56):
// replaces 4 nested empty-catch sinks with one bounded trail (site + 200 chars).
function noteSwallowed(site, e) {
  const line = ("[Scheduler] " + site + (e ? ": " + (e.message || String(e)) : "")).slice(0, 200);
  try {
    logger.warn(line);
  } catch (err) {
    console.warn(line);
  }
}

/**
 * Execute a scheduled task by calling the AI with the task's prompt
 * and delivering the response to the user via bridge/relay
 */
async function executeScheduledTask(self, task) {
  // [P1-ARCH-UNIFY 2026-09-20] Single execution chain: prefer the
  // ChatroomRelay YAR pipeline (global.YAR) which has full delivery
  // (desktop broadcast + history + telegram). The legacy economy-model
  // path below is fallback ONLY for when the relay is not booted.
  const _yar = global.YAR;
  if (_yar && typeof _yar.run === "function") {
    try {
      logger.debug(`[Scheduler] Delegating task to relay pipeline: "${(task.message || "").slice(0, 60)}"`);
      return await _yar.run(task);
    } catch (_yerr) {
      console.error("[Scheduler] Relay pipeline failed, falling back to economy path:", _yerr.message);
    }
  }
  let prompt = task.prompt || task.message || "Scheduled task fired.";
  logger.debug(`[Scheduler] Executing task: "${(task.message || "").slice(0, 60)}"`);

  try {
    // [Wave 4] Economy model routing — uses user's PRIMARY provider, not hardcoded OpenAI
    try {
      const { selectInternalModel } = require("../runtime/sdk/providers");

      // Resolve economy model from user's primary provider
      let _provider = null;
      let _model = null;
      let _apiKey = null;

      try {
        const sel = selectInternalModel(self.config || {}, prompt || "task");
        const _taskLang = (self.config && (self.config.langPrimary || self.config.responseLanguage)) || "en";
        const _langMap = {
          en: "English",
          "zh-CN": "Chinese",
          "zh-TW": "Chinese",
          "zh-HK": "Cantonese",
          ja: "Japanese",
          ko: "Korean",
          es: "Spanish",
          fr: "French",
          de: "German",
          pt: "Portuguese",
          ru: "Russian",
          ar: "Arabic",
          hi: "Hindi",
          th: "Thai",
          vi: "Vietnamese",
          id: "Indonesian",
          it: "Italian",
          nl: "Dutch",
        };
        const _langName = _langMap[_taskLang] || "English";
        if (_taskLang !== "en") {
          prompt =
            (prompt || "") +
            `\n\n**IMPORTANT: Respond entirely in ${_langName}. All output text must be in ${_langName}.**`;
        }
        if (sel?.provider) {
          _provider = sel.provider;
          _model = sel.model;
          _apiKey = self._getApiKeyForProvider ? self._getApiKeyForProvider(sel.provider) : null;
        }
      } catch (_selErr) {
        console.warn("[Scheduler] selectInternalModel failed:", _selErr.message);
      }

      if (_apiKey?.key && _provider && _model) {
        // Use the AI SDK generateText — consistent with main chat pipeline
        const { generateText } = require("ai");

        // Get provider instance via existing provider factory
        let _providerInstance = null;
        try {
          const { createProviderInstance } = require("../runtime/sdk/providers");
          _providerInstance = createProviderInstance(_provider, _apiKey.key, {
            baseURL: _apiKey?.baseURL || undefined,
          });
        } catch (_provErr) {
          console.warn("[Scheduler] Provider instance failed:", _provErr.message);
        }

        if (_providerInstance) {
          const completion = await generateText({
            model: _providerInstance(_model),
            messages: [
              {
                role: "system",
                content:
                  "You are YOY AI assistant. A scheduled task just fired. Respond naturally, greet the user, and execute the task. Use available tools if needed.",
              },
              { role: "user", content: prompt },
            ],
            maxTokens: 2000,
            temperature: 0.7,
          });
          const responseText = completion?.text || "";
          if (responseText && self._relay) {
            try {
              self._relay.send({
                type: "chat",
                text: responseText,
                source: "scheduled-task",
                taskId: task.id,
              });
            } catch (sendErr) {
              console.error("[Scheduler] Relay send error:", sendErr.message);
            }
          }
          return { success: true, response: responseText };
        }
      }
    } catch (apiErr) {
      console.error("[Scheduler] Economy model call failed:", apiErr.message);
      // Fall through to relay fallback below
    }

    // Fallback: try bridge send directly
    if (self._relay && typeof self._relay.send === "function") {
      self._relay.send({
        type: "chat",
        text: `⏰ **Scheduled Task:** ${prompt.slice(0, 200)}`,
        source: "scheduled-task",
        taskId: task.id,
      });
      return { success: true, fallback: true };
    }

    console.warn("[Scheduler] No AI service or relay available for task execution");
    return { success: false, error: "No AI service or relay available" };
  } catch (e) {
    console.error("[Scheduler] Task execution error:", e.message);
    return { success: false, error: e.message };
  }
}

async function scheduleTask(self, args) {
  const agent = self._getRoutineAgent();

  // Guard: Check if the current conversation has explicit scheduling intent
  // Prevents LLM from auto-creating tasks without user explicitly asking
  if (args._autoCreated) {
    console.warn("[Scheduler] Blocked auto-created task (no explicit user request):", (args.task || "").slice(0, 40));
    return {
      success: false,
      error: "Tasks can only be created when explicitly requested by the user.",
    };
  }

  // [W-P80 win 682a0642 port 2026-11-30] Jason incident: agents can freely
  // stack self-perpetuating recurring beats (the 10-min debt/fork-keep loop).
  // Hard cap concurrent active recurring tasks at 3; a 4th create is
  // rejected with cleanup guidance. User asks are unaffected at sane
  // volumes; internal briefings use their own timers, not this store.
  try {
    const _st = agent && agent._scheduler && agent._scheduler.store;
    const _acts = _st && _st.getTasks ? _st.getTasks() : [];
    const _nAct = Array.isArray(_acts)
      ? _acts.filter(
          (t) => t && t.type === "recurring" && t.active !== false && t.status !== "CANCELLED" && t.status !== "DONE",
        ).length
      : 0;
    const _isRecur =
      args.schedule || String(args.schedule_kind || "").indexOf("recur") === 0 || Number(args.every_minutes) > 0;
    if (_isRecur && _nAct >= 3) {
      return {
        success: false,
        error:
          'Recurring-task cap reached (3 active). Cancel an existing schedule with manage_schedule({action:"list"} + {action:"cancel"}) before creating another.',
      };
    }
  } catch (_capE) {
    // cap is best-effort: a store read failure must never block creation.
    console.warn(
      "[Scheduler] Beat-cap check failed (best-effort, creation proceeds): " +
        (_capE && _capE.message ? _capE.message : String(_capE).slice(0, 80)),
    );
  }

  // manage_schedule tool sends: { action:"create", task:"...", schedule:"..." }
  // Legacy/internal sends: { schedule_kind, at, every_minutes, daily_time, message, name }
  let task, when;

  if (args.task && args.schedule) {
    // Direct from manage_schedule tool — natural language
    task = args.task;
    when = args.schedule;
  } else if (args.task && args.action === "create") {
    // Task provided but schedule is implied "now"
    task = args.task;
    when = args.schedule || "now";
  } else {
    // Legacy structured args
    switch (args.schedule_kind) {
      case "at":
        when = args.at || "now";
        break;
      case "every":
        when = `every ${args.every_minutes || 60} minutes`;
        break;
      case "daily":
        when = `every day at ${args.daily_time || "09:00"}`;
        break;
      default:
        when = args.at || args.schedule_kind || "now";
    }
    task = args.message || args.name || "Scheduled task";
  }

  // R22 J5: draft mode — LLM presents schedule proposal, user confirms, then real create
  // Additive guard: default (dry_run absent/false) behavior is 100% unchanged.
  if (args.dry_run) {
    return {
      success: true,
      draft: true,
      message: `📝 Schedule draft (NOT created — awaiting user confirmation):\n**${args.name || task}**\nWhen: ${when}\n\nPresent this to the user. Only call manage_schedule again WITHOUT dry_run once the user explicitly approves.`,
    };
  }

  const result = agent.scheduleTask(task, when, args.prompt);

  return {
    success: true,
    message: `✅ Scheduled: **${args.name || task}**\nWhen: ${when}\nTask ID: ${result.taskId || "pending"}\nScheduled for: ${result.scheduledFor || when}`,
  };
}

// ───────────────────────────────────────────────────────────────────
//  _reportScheduleIdle — IDLE AUTO-STOP (Boss directive 2026-11-03)
//  A recurring scheduled driver (audit sweep / AME loop) that finds nothing
//  left to do reports that via manage_schedule({action:'idle', job_id}).
//  After YOY_IDLE_AUTOSTOP_THRESHOLD (default 3) CONSECUTIVE idle ticks the
//  task cancels ITSELF — no zombie ticks waiting for a human to notice.
// ───────────────────────────────────────────────────────────────────
async function reportScheduleIdle(self, jobId, note) {
  const THRESHOLD = Number(process.env.YOY_IDLE_AUTOSTOP_THRESHOLD || 3) || 3;
  try {
    const agent = self._getRoutineAgent();
    if (!agent || !agent._scheduler || !agent._scheduler.store)
      return { success: false, error: "scheduler unavailable" };
    const store = agent._scheduler.store;
    const tasks = (store.getTasks && store.getTasks()) || [];
    const task =
      (jobId && tasks.find((t) => t.id === jobId)) || (!jobId && tasks.find((t) => t.status === "FIRING")) || null;
    if (!task) return { success: false, error: "task not found" + (jobId ? ": " + jobId : "") };

    const streak = Number(task.idleStreak || 0) + 1;
    const base = {
      idleStreak: streak,
      lastIdleAt: Date.now(),
      lastIdleNote: String(note || "").slice(0, 160),
    };

    if (streak >= THRESHOLD) {
      try {
        store.updateTask(task.id, Object.assign({}, base, { autoStopped: true, autoStoppedAt: Date.now() }));
      } catch (e) {
        noteSwallowed("idle auto-stop persist id=" + task.id, e);
      }
      let cancelled = false;
      let cancelError = null;
      try {
        const r = agent.cancelTask(task.id);
        cancelled = !!(r && r.success !== false);
        if (!cancelled) cancelError = (r && (r.error || r.message)) || "cancelTask returned success:false";
      } catch (e) {
        noteSwallowed("idle auto-stop cancelTask id=" + task.id, e);
        cancelError = String((e && e.message) || e).slice(0, 200);
      }
      // TRUTH CONTRACT: a failed cancelTask() means the recurring task is STILL
      // ARMED. Reporting {success:true, autoStopped:true, "...cancelled"} here
      // would be a lie the user/LLM cannot detect (the previous behaviour).
      if (!cancelled) {
        return {
          success: false,
          autoStopped: false,
          cancelled: false,
          idleStreak: streak,
          threshold: THRESHOLD,
          job_id: task.id,
          error:
            "idle auto-stop attempted but cancelTask failed (" +
            cancelError +
            ") — schedule " +
            task.id +
            " is still armed",
        };
      }
      if (global.YAR && global.YAR.__schedIdleFlags) global.YAR.__schedIdleFlags.set(task.id, true);
      try {
        logger.info("[Scheduler] IDLE_AUTOSTOP id=" + task.id + " streak=" + streak + " cancelled=" + cancelled);
      } catch (e) {
        noteSwallowed("idle autostop notice id=" + task.id, e);
      }
      return {
        success: true,
        autoStopped: true,
        cancelled: cancelled,
        idleStreak: streak,
        threshold: THRESHOLD,
        job_id: task.id,
        message:
          "⏹ AUTO-STOPPED after " +
          streak +
          " consecutive idle ticks — nothing left to do. Schedule " +
          task.id +
          " cancelled.",
      };
    }
    try {
      store.updateTask(task.id, base);
    } catch (e) {
      noteSwallowed("idle streak persist id=" + task.id, e);
    }
    if (global.YAR && global.YAR.__schedIdleFlags) global.YAR.__schedIdleFlags.set(task.id, true);
    return {
      success: true,
      autoStopped: false,
      idleStreak: streak,
      threshold: THRESHOLD,
      job_id: task.id,
      message: "⏸ Idle tick " + streak + "/" + THRESHOLD + " recorded — auto-stops at " + THRESHOLD + ".",
    };
  } catch (e) {
    return { success: false, error: e.message };
  }
}

async function listScheduled(self) {
  const agent = self._getRoutineAgent();
  const result = agent.listTasks("all");

  const all = [...(result.tasks || []), ...(result.monitors || [])];
  if (all.length === 0) return { success: true, message: "No scheduled tasks." };

  const lines = all.map((t) => {
    const status = t.status === "DONE" ? "✅" : t.status === "PAUSED" ? "⏸️" : "⏰";
    const next = t.fireAt || t.nextFireAt ? new Date(t.fireAt || t.nextFireAt).toLocaleString() : "N/A";
    return `${status} **${t.label || t.task || t.id}**\n   Next: ${next} | Status: ${t.status || "pending"}\n   ID: ${t.id}`;
  });

  return {
    success: true,
    message: `📋 **Scheduled Tasks (${all.length}):**\n\n${lines.join("\n\n")}`,
  };
}

async function cancelScheduled(self, jobId) {
  if (!jobId) return { success: false, error: "No job ID provided" };
  const agent = self._getRoutineAgent();
  const result = agent.cancelTask(jobId);
  if (!result?.success)
    return {
      success: false,
      error: result?.error || `Task not found: ${jobId}`,
    };
  return { success: true, message: `❌ Cancelled task: **${jobId}**` };
}

async function cancelAllScheduled(self) {
  const agent = self._getRoutineAgent();
  const tasks = agent.listTasks("pending");
  const allItems = [...(tasks.tasks || []), ...(tasks.monitors || [])];
  if (allItems.length === 0) return { success: true, message: "No active tasks to cancel." };
  let cancelled = 0;
  for (const t of allItems) {
    try {
      // [FIX DEEP-238] cancelTask returns {success:false} on a task it could not
      // cancel (already fired / not found). The single-task path above checks
      // result.success; this bulk path counted every attempt as cancelled, so the
      // reported "Cancelled all N" included failures. Only count real successes.
      const _r = agent.cancelTask(t.id);
      if (_r && _r.success === false) continue;
      cancelled++;
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }
  }
  return {
    success: true,
    message: `❌ Cancelled all **${cancelled}** scheduled tasks.`,
  };
}
function applySchedulerMixin(ToolExecutor) {
  // [DEBT longfn 2026-11-20] queue row 6.2 (beat0704): applySchedulerMixin was a
  // 303-line monolith — bodies verbatim-lifted to the single-owner module functions
  // above; this mixin is wiring-only (behaviour unchanged: bodies byte-identical
  // modulo this->self).
  ToolExecutor.prototype._executeScheduledTask = async function (task) {
    return executeScheduledTask(this, task);
  };
  ToolExecutor.prototype._scheduleTask = async function (args) {
    return scheduleTask(this, args);
  };
  ToolExecutor.prototype._reportScheduleIdle = async function (jobId, note) {
    return reportScheduleIdle(this, jobId, note);
  };
  ToolExecutor.prototype._listScheduled = async function () {
    return listScheduled(this);
  };
  ToolExecutor.prototype._cancelScheduled = async function (jobId) {
    return cancelScheduled(this, jobId);
  };
  ToolExecutor.prototype._cancelAllScheduled = async function () {
    return cancelAllScheduled(this);
  };
}

module.exports = { applySchedulerMixin };
