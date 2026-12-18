// Scheduled-task executor family (AME C641 — extracted byte-verbatim from
// relay-scheduled-tasks.js).
// Token-Efficiency tool allowlist + _slimScheduledTools + the full
// _executeScheduledTask pipeline body. Dependencies ({diag, execLog}) are
// injected — no relay module state captured (same pattern as
// relay-scheduled-postrun.js). The host keeps a thin async wrapper so the
// pinned `ChatroomRelay.prototype._executeScheduledTask = async function`
// signature form stays in relay-scheduled-tasks.js (p3-66 / r92 G-integrity).
//
// [debt src::longfn::relay-scheduled-executor::5 — 2026-11-20] The 207-line
// makeScheduledExecutor body is split into module-level single-owner helpers
// (same pattern as #4191). The closure now owns ONLY the skip-if-busy state
// (pinned by w1114b) and a short pipeline orchestrator; every pinned string
// and every exit-path behaviour is preserved verbatim.

// ── OWNER 1: Token-Efficiency budget ────────────────────────────────────────
// [Token Efficiency 2026-10-24, Boss directive - ported from window PR #286]
// Fleet data (Ivan Windows, token-stats 2026-10-23): 131 scheduled runs,
// 11.7M prompt tokens, avg 87K/run vs ~500 completion - 99% of spend is
// context re-send, the ~60-tool registry being the largest fixed block.
// Scheduled drivers get a slim allowlist; fail-open on unexpected format.
const _SCHED_TOOL_ALLOWLIST = new Set([
  "read_file",
  "read_file_chunk",
  "list_directory",
  "search_code",
  "check_syntax",
  "save_file",
  "edit_file",
  "shell_exec",
  "run_tests",
  "git_status",
  "git_diff",
  "git_log",
  "git_commit",
  "memory_read",
  "memory_search",
  "memory_list",
  "recall_context",
  "memory_write",
  "query_knowledge",
  "list_knowledge",
  "block_run",
  "manage_schedule",
  "plan_project",
  "track_progress",
  "get_active_plan",
  "web_search",
  "open_url",
  "take_screenshot",
]);
const _SCHED_MAX_STEPS = 40; // was Infinity - routine drivers never need unbounded loops; interactive chat keeps its tier ceiling

// OWNER 2: slim a tool registry down to the scheduled allowlist (fail-open on
// unexpected shapes so a registry format change can never brick the driver).
function _slimScheduledTools(tools) {
  try {
    if (Array.isArray(tools)) {
      const nameOf = (t) => (t && t.function && t.function.name) || (t && t.name) || null;
      const filtered = tools.filter((t) => _SCHED_TOOL_ALLOWLIST.has(nameOf(t)));
      return filtered.length >= 8 ? filtered : tools;
    }
    return tools;
  } catch (_) {
    return tools;
  }
}

// OWNER 3: scheduled-turn system prompt, including the IDLE PROTOCOL section.
// (Boss directive 2026-11-03): a recurring driver with nothing left to do
// must SAY SO, so the scheduler auto-cancels itself.
function _buildScheduledSysPrompt(task, label, taskId) {
  const sysPrompt = task?.prompt || task?.message || label;
  const scheduledSysPrompt = `You are YOY AI assistant. A scheduled task just fired. The user set up this task earlier.

Task description: "${sysPrompt}"

Greet the user naturally, explain that this is a scheduled task firing, then execute the task fully. Use your available tools (web search, file operations, etc.) as needed. Be helpful, concise, and deliver real value.`;

  const _idleThreshold = Number(process.env.YOY_IDLE_AUTOSTOP_THRESHOLD || 3) || 3;
  const _idleProtocol =
    task?.type === "recurring" || Number(task?.intervalMs) > 0
      ? '\n\n\u23f8 IDLE PROTOCOL \u2014 recurring task id: "' +
        taskId +
        '".\nIf this tick found NOTHING to do (no new work, nothing changed since the last tick): do NOT write a full report. Call manage_schedule({action:"idle", job_id:"' +
        taskId +
        '", note:"<one line why it is idle>"}) and reply with ONE short line. After ' +
        _idleThreshold +
        " consecutive idle ticks YOY cancels this schedule automatically. If you did real work, do NOT call idle."
      : "";
  return scheduledSysPrompt + _idleProtocol;
}

// OWNER 4: provider-noise detector (UX-NOISE-POLICY, 2026-10-30 Boss
// directive). Background scheduled tasks whose LLM call failed with a
// provider-level error must NOT broadcast the scary "Error: ⚠️ ..." text to
// user channels — the error is provider-transient; the next cycle retries
// automatically.
function _isProviderNoiseText(responseText) {
  return (
    typeof responseText === "string" &&
    responseText.startsWith("Error: ⚠️") &&
    /AI quota exceeded|API key rejected|Model unavailable|Couldn't reach the AI provider|AI failed to respond|AI error/.test(
      responseText,
    )
  );
}

// OWNER 5: no-YAR fallback path (engine missing at fire time).
async function _schedNoYarFallback(task, label, taskId, _diag) {
  _diag(`EXEC_START id=${taskId} label="${label.slice(0, 60)}" yar=MISSING`);
  const fallbackMsg =
    "⏰ " + label + "\n\n(YOY scheduled this task but the AI engine is not available right now.)";
  this._deliverScheduledResult(task, fallbackMsg, "fallback-no-yar");
  this._trackExecution(task, { success: false, error: "YAR not available", executor: "fallback" });
  await this._relayPostRun(task, false);
  return { success: false, error: "YAR not available" };
}

// OWNER 6: provider-noise suppression path — log it, track it, stay silent;
// users only see results, not infrastructure noise. HQ transparency is
// preserved via _diag audit lines.
async function _schedSuppressProviderNoise(task, taskId, responseText, result, _diag) {
  _diag(
    `YAR_PROVIDER_NOISE_SUPPRESSED id=${taskId} len=${responseText.length} provider=${result?.provider} — silent retry next cycle`,
  );
  this._trackExecution(task, {
    success: false,
    executor: "yar-run",
    error: "provider-noise-suppressed: " + responseText.slice(0, 120),
    provider: result?.provider,
  });
  await this._relayPostRun(task, false);
  return { success: false, error: "provider-noise-suppressed", content: responseText };
}

// OWNER 7: success delivery + tracking + post-run.
async function _schedDeliverSuccess(task, label, responseText, result, streamId) {
  if (responseText && !task?._silent) {
    const summary = "⏰ **" + label + "**\n\n" + responseText;
    await this._deliverScheduledResult(task, summary, result?.provider || "unknown", result, streamId);
  }

  this._trackExecution(task, {
    success: true,
    executor: "yar-run",
    responseLength: responseText.length,
    provider: result?.provider,
    model: result?.model,
  });

  await this._relayPostRun(task, true);

  return {
    success: true,
    executor: "yar-run",
    content: responseText,
    usage: result?.usage || null,
    provider: result?.provider || null,
    model: result?.model || null,
  };
}

// OWNER 8: run-error path (non-provider failures still surface to users).
async function _schedHandleRunError(task, label, taskId, e, _diag) {
  _diag(`YAR_RUN_ERROR id=${taskId} error="${e.message}"`);
  if (!task?._silent) {
    const errMsg = "❌ Scheduled task failed: " + label + " — " + e.message;
    await this._deliverScheduledResult(task, errMsg, "error");
  }
  this._trackExecution(task, { success: false, error: e.message, executor: "unknown" });
  await this._relayPostRun(task, false);
  return { success: false, error: e.message };
}

function makeScheduledExecutor({ diag, execLog }) {
  const _diag = diag;
  const _execLog = execLog;

  // [2026-11-12 P0 Grace] Skip-if-busy. A recurring task (e.g. "every 10 minutes")
  // used to fire into a session whose previous run was still going. Each tick
  // appended ANOTHER copy of the same prompt to the topic history; seventeen
  // copies of one SEO/GEO prompt pushed the file to 1.24 MB, the prompt then
  // exceeded the model window on every turn, and the failure loop re-emitted
  // the same status block until a single assistant message reached 122,838 chars.
  // One tick at a time per task is the invariant; a skipped tick is free.
  const _inFlightTasks = new Set();
  let _inFlightAny = 0;

  return async function (task) {
    const SCHEDULER_TIMEOUT_MS = task?.timeoutMs || (global.YOY_HQ ? Infinity : 300000);

    const label = task?.label || task?.task || task?.message || "Scheduled task";
    const taskId = task?.id || "unknown";
    _execLog(`TRY_EXECUTE id=${taskId} execFn=function msg="${(task?.message || "").slice(0, 40)}"`);

    // [2026-11-12 P0 Grace] One tick at a time — overlap is never useful for a
    // driver: the new tick would see the same world state and duplicate the
    // same work (full rationale at the state owner above).
    if (_inFlightTasks.has(taskId)) {
      _diag(`EXEC_SKIP id=${taskId} reason=previous_tick_still_running`);
      _execLog(`SKIPPED_OVERLAP id=${taskId} inFlight=${_inFlightAny}`);
      return { success: false, skipped: true, error: "previous tick still running" };
    }
    _inFlightTasks.add(taskId);
    _inFlightAny += 1;

    try {
      if (!global.YAR?.run) {
        return await _schedNoYarFallback.call(this, task, label, taskId, _diag);
      }

      _diag(`EXEC_START id=${taskId} label="${label.slice(0, 60)}" type=complex yar=true`);

      const taskText = task?.prompt || task?.message || label;
      const streamId = "sched-" + taskId + "-" + Date.now();
      _diag(`YAR_RUN_START id=${taskId} timeout=${SCHEDULER_TIMEOUT_MS} text="${taskText.slice(0, 60)}"`);

      const result = await global.YAR.run({
        text: taskText,
        systemPromptOverride: _buildScheduledSysPrompt(task, label, taskId),
        source: "scheduled",
        tools: _slimScheduledTools(global.YAR?.tools || []), // [Token Efficiency] slim allowlist for scheduled drivers
        model: this.config?.model || undefined,
        maxSteps: _SCHED_MAX_STEPS, // [Token Efficiency] bounded steps - was Infinity
        timeoutMs: SCHEDULER_TIMEOUT_MS,
        channel: "scheduled",
        streamId,
      });

      const responseText = result?.content || "";
      _diag(`YAR_RUN_DONE id=${taskId} len=${responseText.length} provider=${result?.provider}`);
      // [KEY-TRUTH 2026-11-17] Scheduled turns serve real traffic (the every-10-min
      // debt beat among them). Without this, routing.lastServed goes stale while
      // logs show fresh activity (measured 2026-11-17 05:40: 6/8 agents stale).
      // this = relay (invoked via _runSchedExec.call(this, task)).
      require("../runtime/sdk/record-served-route-safe").recordServedRouteSafe(this, result, null);

      if (_isProviderNoiseText(responseText)) {
        return await _schedSuppressProviderNoise.call(this, task, taskId, responseText, result, _diag);
      }

      return await _schedDeliverSuccess.call(this, task, label, responseText, result, streamId);
    } catch (e) {
      return await _schedHandleRunError.call(this, task, label, taskId, e, _diag);
    } finally {
      // [2026-11-12 P0 Grace] release the skip-if-busy slot on every exit path
      _inFlightTasks.delete(taskId);
      _inFlightAny = Math.max(0, _inFlightAny - 1);
    }
  };
}

module.exports = { makeScheduledExecutor };
