// [AME C499] Execute/abort/telemetry family — extracted from tool-executor.js
// (class body -> Object.assign prototype mixin; method bodies verbatim,
//  only trailing commas added per C483 idiom).
// Covers: setAbortSignal, killActivePids, executeTool (telemetry wrapper).
const logger = require("../runtime/logger");
const toolTelemetry = require("../tool-telemetry");
const flowMetrics = require("../tools/flow-metrics");
const { tracker: taskTracker } = require("../task-state");
const generativeService = require("../runtime/sdk/generative-service");
// [W1110 2026-11-10] Bounded, redacted trail for execute-path observer failures.
// Every guard inside executeTool (activity stamp, safe-zones probe, flow-metrics
// start/end, repeat-guard notice, dna-recall hint) is ALLOWED to fail: a broken
// observer must never kill a tool call. What was unacceptable is that all six
// failed into an *empty* catch, so "tool metrics went dark mid-turn", "repeat
// guard stopped warning" or "dna-recall hint silently vanished" left zero
// evidence behind. Fix is a trail, not a throw:
//   * one line per code per process, hard cap 10 codes (executeTool runs on
//     EVERY tool call — an uncapped trail would be a log bomb)
//   * identity only (err.code || err.name), never err.message — it carries
//     absolute user paths
//   * self-protecting: a throwing logger is swallowed, never propagated
// Contract unchanged: pre-fix behaviour (every guard still swallows) and return
// shapes are byte-identical; this adds observability only.
const _EXEC_DEGRADE_LIMIT = 10;
const _execDegradeSeen = new Set();
let _execDegradeFailures = 0;
function logError(code, err) {
  try {
    if (_execDegradeSeen.has(code)) return;
    if (_execDegradeSeen.size >= _EXEC_DEGRADE_LIMIT) {
      _execDegradeFailures += 1;
      return;
    }
    _execDegradeSeen.add(code);
    const identity = (err && (err.code || err.name)) || "unknown";
    const tail = _execDegradeFailures ? " (+" + _execDegradeFailures + " code(s) dropped)" : "";
    logger.warn("[ToolExecutor] degrade " + code + ": " + identity + tail);
  } catch (_logErr) {
    // Counter-capture, not swallowing: a logger that throws is itself a failure
    // worth counting, and it must never propagate into the tool call.
    _execDegradeFailures += 1;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// [DEBT c86 2026-11-18] Cohesive helpers extracted verbatim from executeTool
// (Cognitive Complexity 86 → ≤30). Each observer mechanism now has a single
// owner. Behaviour contract unchanged: same guard codes, same return shapes,
// same order of side effects, comments preserved.
// ─────────────────────────────────────────────────────────────────────────────

// File-op path extraction (first string hit wins: path → file_path → filePath
// → file → filename). Was a 5-deep nested ternary inline in executeTool.
function extractToolPath(args) {
  if (!args || typeof args !== "object") return null;
  for (const key of ["path", "file_path", "filePath", "file", "filename"]) {
    if (typeof args[key] === "string") return args[key];
  }
  return null;
}

// [safe-zones wiring 2026-11-07, mode: LOG-ONLY] safe-zones.js (carved from
// main.js C229) was never re-wired — filesystem zone validation existed as
// an orphan while agents freely touched any path. Hard-enforce would break
// legitimate out-of-zone workflows today (fleet dataRoots, repo worktrees,
// C:\YOY partner data), so phase 1 = observability: every file-op tool call
// carrying a path outside the safe zones is logged for the security
// footprint. Phase 2 (product decision) flips _SAFE_ZONES_MODE to "enforce"
// and returns a blocked result here. Zero behaviour change in log mode.
function probeSafeZones(toolName, args) {
  // [win#990 parity 2026-11-30] The guard is now ENFORCEABLE. Mode reads
  // YOY_SAFE_ZONES_MODE; anything that is not exactly "enforce" stays "log", so
  // every existing build keeps today's behaviour. In enforce mode an out-of-zone
  // file-op returns a shaped block instead of proceeding; the audit line is
  // emitted in BOTH modes (observability survives enforcement).
  const _modeRaw = String(process.env.YOY_SAFE_ZONES_MODE || "")
    .trim()
    .toLowerCase();
  const _SAFE_ZONES_MODE = _modeRaw === "enforce" ? "enforce" : "log";
  try {
    const _p = extractToolPath(args);
    if (_p) {
      const sz = require("../main/safe-zones");
      const _v = sz.validateFileAccess(_p, toolName);
      if (!_v.allowed) {
        // Keep the pinned "[SAFE-ZONES:${mode}]" prefix (safe-zones-wiring asserts it) and add the truth after it.
        logger.warn(
          `[SAFE-ZONES:${_SAFE_ZONES_MODE}] ` +
            (_SAFE_ZONES_MODE === "enforce"
              ? `BLOCKED ${toolName} -> ${_p}`
              : `out-of-zone ${toolName} ALLOWED (not enforced) -> ${_p}`),
        );
        if (_SAFE_ZONES_MODE === "enforce") {
          return {
            success: false,
            safeZoneBlocked: true,
            tool: toolName,
            error: `[SAFE ZONE] File operation "${toolName}" blocked: ${_p} is outside the allowed zones.`,
          };
        }
      }
    }
  } catch (_) {
    /* observability only — never fatal */ logError("safe_zones_probe", _);
  }
  return null;
}

// ── Repeat-guard: break identical failing-call loops at the source ─────
// E4/E5 audit: the same tool+args call repeated up to 136× with zero
// progress (photo scans, render retries, shell typo re-tries). Pre-check
// refuses the call BEFORE it burns another round-trip. Returns the blocked
// result, or null when the call may proceed.
function repeatGuardBlocked(_repeatGuard, toolName, args) {
  if (!_repeatGuard) return null;
  const _pre = _repeatGuard.preCheck(toolName, args);
  if (!_pre.tripped) return null;
  logger.warn(`[ToolExecutor] repeat-guard BLOCKED ${toolName} (identical failure x${_pre.count})`);
  return {
    success: false,
    blocked: true,
    output:
      `\u{1F501} BLOCKED by repeat-guard: "${toolName}" has already failed ${_pre.count} ` +
      `times in a row with identical arguments. Do NOT retry the same call — ` +
      `change your approach: use a different tool, change the arguments, or read the ` +
      `error and fix the root cause.`,
  };
}

// Post-call half of the repeat-guard: record outcome, and [2026-10-01] early
// whisper — fires one failure BEFORE the block threshold, teaching the
// strategy change while still allowed. Returns the (possibly decorated) result.
function recordRepeatGuardOutcome(_repeatGuard, toolName, args, result) {
  if (!_repeatGuard) return result;
  try {
    const _streak = _repeatGuard.record(toolName, args, result);
    if (
      !result.success &&
      typeof result.output === "string" &&
      typeof _streak === "number" &&
      _streak === _repeatGuard.threshold - 1
    ) {
      result = Object.assign({}, result, {
        output:
          result.output +
          "\n\n\u26a0\ufe0f repeat-guard: this exact call has failed " +
          _streak +
          "\u00d7 in a row \u2014 " +
          "the next identical failure will be BLOCKED. Change strategy now: different tool, " +
          "different arguments, or fix the reported root cause.",
      });
    }
  } catch (_) {
    /* never fatal */ logError("repeat_guard_notice", _);
  }
  return result;
}

// [dna-recall wiring 2026-11-07] Generic failure-recall for ANY tool (not
// just shell — dna-recall.js shipped this entry point 2026-11-05 with a
// documented catch-block integration but nothing called it; failure lessons
// only reached shell-preflight paths). Same delivery pattern as the
// repeat-guard whisper: advisory text appended to the failure output the
// model reads. recallOnFailure is zero-cost when nothing matches and never
// throws into the caller's error path (JSDoc contract).
function applyDnaRecallHint(result, toolName) {
  try {
    if (result && !result.success && typeof result.output === "string" && result.output.length > 0) {
      const { recallOnFailure } = require("../runtime/loop-engine/shell-preflight/dna-recall");
      const _dnaHint = recallOnFailure({
        tool: toolName,
        text: String(result.error || result.output || ""),
        trigger: "tool_failure",
      });
      if (_dnaHint) {
        result = Object.assign({}, result, { output: result.output + "\n\n💡 dna-recall: " + _dnaHint });
      }
    }
  } catch (_) {
    /* never fatal */ logError("dna_recall_hint", _);
  }
  return result;
}

// [P3-181] Say what happened: the call ran on unwrapped args, but the model
// should not learn that the wrapped shape is acceptable.
function applyEnvelopeNote(result, toolName, _envelope) {
  if (!_envelope || !result || typeof result !== "object") return result;
  const _note = require("../runtime/envelope-args").envelopeNote(toolName, _envelope.outerKeys);
  if (result.success === true) {
    if (typeof result.output === "string" && result.output) {
      result = Object.assign({}, result, { output: result.output + "\n\n\u26a0\ufe0f " + _note });
    } else if (!result.blocked) {
      result = Object.assign({}, result, { output: "\u26a0\ufe0f " + _note });
    }
  } else if (typeof result.error === "string" && result.error) {
    result = Object.assign({}, result, { error: result.error + "\n\n\u26a0\ufe0f " + _note });
  }
  return result;
}

// ── Tool Output Summariser (GenerativeService) ─────────────────────────────
// Summarise large tool outputs (>6000 chars) to reduce context window burn.
// Only applies to successful results with large text output.
// 2026-10-11 FIX (Eric): align with P1 AUTO-SPILL (0adf2cfb). The 2000 cap
// was the PRE-autospill number — auto-spill deliberately passes shell
// outputs <= 6000 in FULL and returns head+tail+read_file pointer above
// that. The summariser was eating those passthroughs (incl. the spill
// pointer itself), forcing re-fetch loops (HQ self-audit-2026 cluster).
// Rules now:
//   1. threshold 2000 -> 6000 (matches autospill passthrough exactly)
//   2. never summarise an output already carrying a spill pointer —
//      its display architecture is already handled, pointer must survive
async function maybeSummariseOutput(result, toolName) {
  if (!(result?.success && generativeService.isReady)) return result;
  try {
    const outputText = result.output || result.data || result.content || result.stdout || "";
    const MAX_TOOL_OUTPUT = 6000;
    if (
      typeof outputText === "string" &&
      outputText.length > MAX_TOOL_OUTPUT &&
      !outputText.includes("OUTPUT TRUNCATED FOR DISPLAY")
    ) {
      const summary = await generativeService.summariseToolOutput(toolName, outputText);
      if (summary) {
        result._originalLength = outputText.length;
        result._summarised = true;
        if (result.output) result.output = summary;
        else if (result.data) result.data = summary;
        else if (result.content) result.content = summary;
        else if (result.stdout) result.stdout = summary;
        logger.debug("[ToolExecutor] Output summarised: " + outputText.length + " → " + summary.length + " chars");
      }
    }
  } catch (summariseErr) {
    console.warn("[ToolExecutor] Output summarisation failed (non-fatal):", summariseErr.message);
  }
  return result;
}

function applyExecuteFamily(ToolExecutor) {
  Object.assign(ToolExecutor.prototype, {
    // ============================================
    // ABORT SUPPORT — Called by relay.abortCurrentMission()
    // Stores the agent's AbortSignal so _runCommand can check it mid-execution.
    // Also provides killActivePids() to SIGTERM all tracked child processes.
    // ============================================
    // [P3-180 2026-11-01] `owner` is the run's own AbortController (`_taskAbort`)
    // — an identity token, never read as a value. It lets a run ask "is the slot
    // describing ME?" instead of "is the slot aborted?", which is the question
    // two concurrent runs can never answer from one slot (see run-signal.js).
    setAbortSignal(signal, owner = null) {
      this._abortSignal = signal;
      this._abortSignalOwner = owner || null;
      // [2026-12-24 LANE-WORKFLOW] A new turn starts unpinned → backend (Playwright) lane.
      // The pin used to be sticky for the life of the process: one control_user_browser
      // turn sent every later research web_* call into the user's real browser.
      this._browserLanePin = null;
      // [P3-241 2026-11-22] Stamp WHEN and WHO wrote this slot. The slot is
      // written once per run start and (before this fix) never cleared, so a
      // finished turn's abort stayed readable by the next turn's tools. The
      // gate now refuses a slot whose run has ended (active === false).
      this._abortSignalMeta = {
        at: Date.now(),
        active: true,
        seq: (this._abortSignalMeta ? this._abortSignalMeta.seq || 0 : 0) + 1,
      };
    },

    // [P3-241] The top-level turn ended: this slot no longer describes a live
    // run, so its signal must stop deciding whether a tool may run. Keeps the
    // signal object for diagnostics; drops its authority.
    clearAbortSignal() {
      if (this._abortSignalMeta) this._abortSignalMeta.active = false;
      this._abortSignalMeta = this._abortSignalMeta
        ? { ...this._abortSignalMeta, active: false, clearedAt: Date.now() }
        : { at: 0, active: false, seq: 0, clearedAt: Date.now() };
      return true;
    },

    // [P3-146 2026-11-01] Read side of the same slot the master abort gate blocks
    // on (tool-executor.js `_abortSignal?.aborted`). The agent loop asks for it so
    // it can stop stepping when the gate in front of its tools is shut — the gate
    // and the loop must never disagree about whether tools still work.
    //
    // [P3-180 2026-11-01] With `owner` (the caller's `_taskAbort`), answer only
    // when the slot is that owner's own signal. Without it, return the slot — the
    // historical behaviour — so non-run callers are untouched. Why it matters:
    // asked blind, a healthy run reads ANOTHER run's abort and stops stepping on
    // tools that would have worked (the mirror image of the blocked-in-flight run
    // P3-146 was written for). Ownership makes both halves answerable.
    getAbortSignal(owner = null) {
      if (!owner) return this._abortSignal;
      return this._abortSignalOwner === owner ? this._abortSignal : null;
    },

    killActivePids() {
      // ── Abort Desktop Agent autonomous task ──────────────────────────────
      if (this._desktopAgentInstance?._activeTask) {
        try {
          this._desktopAgentInstance.abort();
          logger.info("[ToolExecutor] Desktop Agent autonomous task aborted");
        } catch (_) {
          logError("desktop_agent_abort", _);
        }
      }
      // ── Kill tracked child processes ──────────────────────────────────────
      let killed = 0;
      for (const pid of this._activePids) {
        try {
          // [R01-F010] tracked children are spawned `detached` → each leads its own
          // process group. SIGTERM the GROUP (negative pid) so grandchildren
          // (e.g. `npx vitest` → node) die too instead of being orphaned. Without
          // this, a user Stop left runaway descendants that kept writing files.
          if (process.platform !== "win32") {
            process.kill(-pid, "SIGTERM");
          } else {
            process.kill(pid, "SIGTERM");
          }
          killed++;
        } catch (_) {
          // group kill failed (non-detached/legacy child, or already exited) — fall back to single pid
          try {
            process.kill(pid, "SIGTERM");
            killed++;
          } catch (_) {
            logError("group_kill_fallback", _);
          }
        }
      }
      this._activePids.clear();
      if (killed > 0) {
        logger.info("[ToolExecutor] Killed " + killed + " active child process(es) on abort");
      }
      return killed;
    },

    // ============================================
    // TELEMETRY WRAPPER — Issues #13, #17, #18, #24
    // Wraps _executeToolCore to record invocations, task state, + failure packets.
    // [DEBT c86 2026-11-18] Orchestration-only after helper extraction — every
    // observer mechanism (safe-zones, repeat-guard, dna-recall, envelope note,
    // summariser) lives in its single-owner helper above.
    // ============================================
    async executeTool(toolName, args = {}) {
      const _start = Date.now();
      require("../runtime/sdk/turn-heartbeat").touch(this.dataDir); // [P3-85] tool dispatch → turn is LIVE (covers long single-tool runs)
      // D14-F001 fix: stamp the shared busy-signal global consumed by
      // auto-restart._defaultBusyProbes() and update-handlers._isTaskBusy().
      // It was previously read-only and NEVER written anywhere, so the
      // "recent tool activity => busy" probe was a dead signal (always false):
      // an opted-in auto-restart could fire mid-turn and kill working tasks.
      try {
        global.__YOY_NOTE_ACTIVITY_AT = Date.now();
      } catch (_) {
        /* never fatal */ logError("activity_stamp", _);
      }
      // [Fleet audit 2026-10-24] 3x/14h "Unknown tool: shell_command" — agents
      // learned the wrong name from DNA lessons. Normalize to the canonical
      // shell_exec (inherits the same "shell" permission gate + timeout stack).
      if (toolName === "shell_command") toolName = "shell_exec";
      // [P3-181 2026-11-02] The model sometimes wraps the whole call inside
      // itself: { tool: "shell_exec", args: { command: "…" } }. The command was
      // complete and runnable (GraceRoy 15:07Z / Fay 18:25Z), but the executor
      // read a top-level `command`, found none, and answered "command field is
      // empty" — one white turn per row. The payload names the tool it belongs
      // to, so unwrapping it is recovery, not inference; any ambiguous shape is
      // refused and keeps the legacy path. See runtime/envelope-args.js.
      // The detector is pure and returns null instead of throwing, so this needs
      // no catch of its own (a swallowed catch here would raise the W50 ratchet).
      const _envelopeApi = require("../runtime/envelope-args");
      const _rawArgs = args;
      let _envelope = _envelopeApi.unwrapEnvelope(toolName, args);
      // [P3-203 2026-11-02] same wrapper with the tool name absent (or carrying a
      // descriptive sibling like `purpose`). Not provable by name, so it is proven
      // by schema: every inner key must be a parameter this tool declares and at
      // least one must be a required field the top level is missing. See
      // runtime/envelope-args.js.
      if (!_envelope) _envelope = _envelopeApi.unwrapNested(toolName, args);
      if (_envelope) args = _envelope.args;
      const _b = require("../runtime/action-budget").checkActionBudget(this, toolName);
      if (_b) return _b;
      const _sz = probeSafeZones(toolName, args);
      if (_sz) return _sz; // [win#990 parity] enforce mode blocks the call
      // P0: record step gap (LLM round-trip wait since last tool ended)
      try {
        flowMetrics.onToolStart(toolName);
      } catch (_) {
        /* never fatal */ logError("flow_metrics_start", _);
      }
      let _repeatGuard = null;
      try {
        _repeatGuard = require("../runtime/loop-engine/repeat-guard").shared;
      } catch (_) {
        logError("repeat_guard_require", _);
      }
      const _blocked = repeatGuardBlocked(_repeatGuard, toolName, args);
      if (_blocked) return _blocked;
      // [2026-12-24 LANE-WORKFLOW] browser no-progress guard — a page whose state never
      // changes is a loop even when every call has different args (screenshot→click→…).
      try {
        const _bpBlock = require("../runtime/loop-engine/browser-progress-guard").preCheck(toolName, args);
        if (_bpBlock) return _bpBlock;
      } catch (_) {
        logError("browser_progress_pre", _);
      }
      // [C77 P3] Stall Sentinel — heartbeat watch (pass-through, observational):
      // observe() returns the SAME promise; a silent automation call past 45s
      // fires one screenshot + user report. Non-automation tools skip untouched.
      const _coreCall = this._executeToolCore(toolName, args);
      const _watchedCall = this._stallSentinel ? this._stallSentinel.observe(toolName, _coreCall, args) : _coreCall;
      let result = await _watchedCall;
      result = recordRepeatGuardOutcome(_repeatGuard, toolName, args, result);
      result = applyDnaRecallHint(result, toolName);
      try {
        result = require("../runtime/loop-engine/browser-progress-guard").noteResult(toolName, args, result);
      } catch (_) {
        logError("browser_progress_note", _);
      }
      const elapsed = Date.now() - _start;
      result = applyEnvelopeNote(result, toolName, _envelope);
      // [P3-83/P3-115] empty-args note is schema-aware — see src/runtime/empty-args.js
      result = require("../runtime/empty-args").decorateFailure(result, args, toolName);
      // [P3-203] A nested payload we could NOT recover must not be answered as a
      // missing value: the fields exist, one level down. Diagnose on the RAW args
      // (args may already be the unwrapped object above).
      if (!_envelope) result = _envelopeApi.decorateNested(result, _rawArgs, toolName);
      // P0: record latency histogram sample + flow progress
      try {
        flowMetrics.onToolEnd(toolName, elapsed, result?.success);
      } catch (_) {
        /* never fatal */ logError("flow_metrics_end", _);
      }

      // Record telemetry (success rates per tool — Issue #13/#24)
      toolTelemetry.record(toolName, result, elapsed);

      // Record step in task state tracker — tracks what was attempted (Issue #17)
      const activeTask = taskTracker.getActive();
      if (activeTask) taskTracker.recordStep(activeTask.id, toolName, args, result);

      // ── P3a: mark matching failure patterns as recovered on success ────────
      if (result?.success) {
        try {
          require("../tools/failure-patterns").markRecovered(toolName, args);
        } catch (_) {
          logError("failure_patterns_mark_recovered", _);
        }
      }

      // Structured repro capture on non-blocked failures (Issue #18)
      if (result && !result.success && !result.blocked) {
        toolTelemetry.captureFailurePacket(toolName, args, result, elapsed);
      }

      return await maybeSummariseOutput(result, toolName);
    },
  });
}

module.exports = { applyExecuteFamily };
