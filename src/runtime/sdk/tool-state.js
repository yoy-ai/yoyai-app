"use strict";
/**
 * YOY SDK Runtime — Tool State (extracted from tools.js 2026-10-17, AME Cycle 6)
 * Single owner of mutable wiring state: executor, dataDir, specialists, callbacks.
 * tools.js (facade) + tool-defs.js consume via `S` live getters so rebinding
 * stays correct across module boundaries (no stale snapshots).
 */

const path = require("path");
const fs = require("fs");
const logger = require("../logger"); // MUST be early — used throughout module scope
const { getPath } = require("../paths"); // canonical directory map — single source of truth
const diagTrail = require("../diag-trail"); // bounded action/error trail → bug reports are traceable

// ── Executor instance (set by SDKAgent on init) ──────────────────────────────
let _executor = null;
let _dataDir = null;
let _fileManager = null; // FileManager singleton
let _runResearch = null; // ResearchAgent.runResearch fn
let _routineAgent = null; // RoutineAgent singleton
let _betaFeedback = null; // BetaFeedback singleton (beta pipeline)
const _monitorSystems = null; // SystemsMonitor injectable (check_systems tool)

// ── Session memory tracking ─────────────────────────────────────────────────
// On /reset we purge any user_memories/ file that was modified AFTER session
// start. This prevents context bleed across /reset even when the AI didn't
// call memory_write (e.g. file came from a previous YOY run).
const _sessionWrittenKeys = new Set(); // explicit write-tracking backup
const _sessionStartTime = Date.now(); // set when module loads (YOY boot)

// ── Last model used (w1219) ──────────────────────────────────────────────
// The agent run records the model right before each provider call so tools that
// stamp provenance (document footers) can name the model that actually produced
// the content. Session-scoped, in-memory only — never persisted.
let _lastModelUsed = "";

function setLastModelUsed(label) {
  _lastModelUsed = typeof label === "string" ? label.slice(0, 120) : "";
}

function getLastModelUsed() {
  return _lastModelUsed;
}

/**
 * Purge all memory_write files written during the current session.
 * Strategy: delete any file in user_memories/ whose mtime >= _sessionStartTime,
 * plus anything explicitly tracked in _sessionWrittenKeys (catches edge cases).
 * Called by relay.js on /reset.
 */
function purgeSessionMemories() {
  if (!_dataDir) return 0;
  const memDir = getPath("memories", _dataDir);
  if (!fs.existsSync(memDir)) return 0;
  let count = 0;
  try {
    const files = fs.readdirSync(memDir);
    for (const fname of files) {
      if (!fname.endsWith(".json")) continue;
      const fpath = path.join(memDir, fname);
      try {
        const mtime = fs.statSync(fpath).mtimeMs;
        const key = fname.replace(/\.json$/, "");
        if (mtime >= _sessionStartTime || _sessionWrittenKeys.has(key)) {
          fs.unlinkSync(fpath);
          count++;
        }
      } catch (_) {
        if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
      }
    }
  } catch (_) {
    if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
  }
  const tracked = _sessionWrittenKeys.size;
  _sessionWrittenKeys.clear();
  logger.debug(
    `[SDK:Tools] /reset — purged ${count} session memory file(s) (${tracked} key(s) tracked, sessionStart=${new Date(_sessionStartTime).toISOString()})`,
  );
  return count;
}

// [Lane B b25 2026-11-09] memory-integrity fail-open visibility stats.
// Lives HERE (not in the tool-defs packs) so the r21 byte-verbatim zones stay
// pristine. Packs increment via compound-assign so the silent-catch audit
// scores the catches as handled; warn-once latch is the `warned` flag.
// [2026-11-11 RESTORED] dropped by #1698 conflict resolution (took a pre-b25
// lane version); test contract laneb-tooldefs-memory-integrity pins this seam.
const laneBRecallErrors = {
  corruptFiles: 0,
  skippedFiles: 0,
  skippedDirs: 0,
  dciCorruptLines: 0,
  dciSkippedFiles: 0,
  corpusScanFailures: 0,
  warned: false,
};
const laneBMemoryWriteErrors = { createdAtRescueFailures: 0, warned: false };

function __laneBResetMemoryIntegrityStatsForTest() {
  laneBRecallErrors.corruptFiles = 0;
  laneBRecallErrors.skippedFiles = 0;
  laneBRecallErrors.skippedDirs = 0;
  laneBRecallErrors.dciCorruptLines = 0;
  laneBRecallErrors.dciSkippedFiles = 0;
  laneBRecallErrors.corpusScanFailures = 0;
  laneBRecallErrors.warned = false;
  laneBMemoryWriteErrors.createdAtRescueFailures = 0;
  laneBMemoryWriteErrors.warned = false;
}

function setExecutor(executor, dataDir) {
  _executor = executor;
  _dataDir = dataDir;
  if (typeof rebindAmeFacade === "function") rebindAmeFacade();
}

// Phase 2 specialist refs
let _recallContext = null; // MemoryKeeper.recall fn
let _memoryMetadata = null; // MemoryMetadata instance for indexing

// Phase 3 specialist refs
let _planProject = null; // TaskPlanner.planProject fn
let _trackProgress = null; // TaskPlanner.trackProgress fn
let _getActivePlan = null; // TaskPlanner.getActivePlan + formatPlan fns
// [Wave 10 Cleanup] Removed: research-curator variables — replaced by smart scheduled tasks (manage_schedule)

/**
 * Wire specialist agents into the tool layer.
 * Called once at boot after agents are initialized.
 */
function setSpecialists({
  fileManager,
  runResearch,
  routineAgent,
  recallContext,
  planProject,
  trackProgress,
  getActivePlan,
  memoryMetadata,
  betaFeedback,
} = {}) {
  if (fileManager) _fileManager = fileManager;
  if (runResearch) _runResearch = runResearch;
  if (routineAgent) _routineAgent = routineAgent;
  if (recallContext) _recallContext = recallContext;
  if (planProject) _planProject = planProject;
  if (trackProgress) _trackProgress = trackProgress;
  if (getActivePlan) _getActivePlan = getActivePlan;
  if (memoryMetadata) _memoryMetadata = memoryMetadata;
  if (betaFeedback) _betaFeedback = betaFeedback;
  const wired = [
    _fileManager && "FileManager",
    _runResearch && "Research",
    _routineAgent && "RoutineAgent",
    _recallContext && "MemoryKeeper",
    _planProject && "TaskPlanner",
    _betaFeedback && "BetaFeedback",
  ]
    .filter(Boolean)
    .join(", ");
  logger.debug(`[SDK:Tools] Specialists wired — ${wired}`);
}

/**
 * Call the wired executor — routes to src/tool-executor.js (main desktop).
 *  - executeTool(name, args) — primary interface
 *  - execute(name, args)     — legacy alias
 * Note: yar/tools/executor.js was deleted in PR #82 (dead code). Only tool-executor.js is live.
 */
// [debt 2026-11-13] single owner — the error literal was hand-copied into 3 catch sites.
function _toolErr(name, e) {
  return `[Tool ${name} error: ${e.message}]`;
}

/**
 * Record one tool call into the diagnostics trail. A bug report that only says
 * "it broke" is untraceable — the trail tells HQ which tool ran, with what
 * arguments summary, whether it failed and how long it took.
 * Never throws: diagnostics must not be able to break a tool call.
 */
let _toolTrailDropped = 0; // 0 = the trail is healthy; >0 = a record was lost
function _recordToolTrail(name, args, t0, result) {
  try {
    let ok = true;
    let err = null;
    if (typeof result === "string") {
      if (result.indexOf("❌ TOOL FAILED") === 0 || /^\[Tool .* error:/.test(result)) {
        ok = false;
        err = result.slice(0, 400);
      }
    } else if (result && typeof result === "object" && result.success === false) {
      ok = false;
      err = String(result.error || result.message || "success:false").slice(0, 400);
    }
    diagTrail.recordAction({ tool: name, args, ok, ms: Date.now() - t0, err });
    if (!ok && err) diagTrail.recordError({ scope: `tool:${name}`, message: err });
  } catch (_e) {
    _toolTrailDropped++; // trail must never break a tool call — count instead
  }
}

function execTool(name, args) {
  if (!_executor) return Promise.resolve(`[Tool ${name}: executor not initialized]`);
  const _t0 = Date.now();
  // Real desktop ToolExecutor (executeTool) or legacy YAR alias (execute)
  const method =
    typeof _executor.executeTool === "function"
      ? "executeTool"
      : typeof _executor.execute === "function"
        ? "execute"
        : null;
  if (!method) return Promise.resolve(`[Tool ${name}: executor has no execute method]`);
  try {
    return Promise.resolve(_executor[method](name, args))
      .then((r) => {
        const out = _applyCommitBarrier(name, r);
        _recordToolTrail(name, args, _t0, out);
        return out;
      })
      .catch((e) => {
        const out = _toolErr(name, e);
        _recordToolTrail(name, args, _t0, out);
        return out;
      });
  } catch (e) {
    const out = _toolErr(name, e);
    _recordToolTrail(name, args, _t0, out);
    return Promise.resolve(out);
  }
}

// ── Commit Barrier ────────────────────────────────────────────────────────────
// If a tool returns { success: false }, convert the result to an explicit failure
// string BEFORE it reaches the LLM. This prevents the model from saying "Done —
// I completed the action" when the action actually failed.
// Rule: ONLY say "Done" when the tool result explicitly has success: true.
function _applyCommitBarrier(name, result) {
  if (result === null || result === undefined) return result;
  // If result is already a string (error path), pass through as-is
  if (typeof result !== "object") return result;
  // Successful tool result — strip any giant base64 fields to save tokens, pass success signal
  if (result.success === true) {
    // For file/image tools: don't send base64 data to LLM (it's delivered out-of-band)
    if (result.imageUrl?.startsWith("data:")) {
      const { imageUrl, ...rest } = result;
      return { ...rest, note: "Image delivered to chat out-of-band — do not embed base64 in reply." };
    }
    return result;
  }
  // Tool returned failure — make it UNMISSABLE so the LLM cannot claim success
  const reason = result.error || result.message || JSON.stringify(result);
  const blocker = result.blocked ? " (permission or safety block)" : "";
  return (
    `❌ TOOL FAILED${blocker}: ${name} did not complete.\n` +
    `Reason: ${reason}\n` +
    `IMPORTANT: Do NOT say "Done", "I generated", "I sent", or claim this action succeeded. ` +
    `Tell the user exactly what went wrong and what they can do to fix it.`
  );
}

// ── [W13 2026-10-17 AME-TOOLS] Mission Engine exposure (safe subset) ─────────
// Expose planning/status ONLY. Execution (runMission/attachMissions) stays in
// the runtime layer (G11 wiring) — the LLM may plan and inspect, never
// self-trigger execution loops.
// build lazily AFTER _dataDir binds — eager build leaves missionsDir=null (invariant, 2026-10-17).
let _ameFacade = null;
// [LaneB b22 2026-11-09] silent-catch observability (§5): AME facade bind
// failures were silently null — mission tools then report "no missions dir
// bound" with no reason anywhere. Fail-open (null facade, never rethrow)
// unchanged; counted + warn-once now. Test-only injection seam below.
let _ameBindFailures = 0;
let _warnedAmeBindFailure = false;
let _ameOverrideForTest = null;
function rebindAmeFacade() {
  try {
    const ame =
      _ameOverrideForTest ||
      (() => {
        throw new Error("Pro module stripped from the free release tree");
      })();
    _ameFacade = _dataDir ? ame.createAME({ dataDir: _dataDir }) : null;
  } catch (_) {
    _ameBindFailures += 1;
    if (!_warnedAmeBindFailure) {
      _warnedAmeBindFailure = true;
      console.warn(
        "[laneB] rebindAmeFacade: AME module require/createAME threw — facade stays null (mission tools degraded)",
      );
    }
    _ameFacade = null;
  }
}
rebindAmeFacade();

// Injection callback — set by agent.js at session start
let _onDynamicInject = null;
function setDynamicInjectCallback(cb) {
  _onDynamicInject = cb;
}

// Deep Work trigger — set by relay.js when AutoLoopController initializes.
// [2026-11-22] setDeepWorkTrigger removed with deep_work: its only caller was the AutoLoop engine.

// DCI Pure Memory tools — injected when YOY_DCI_MEMORY=true
let _dciTools = null;
function setDCITools(dciTools) {
  _dciTools = dciTools;
  if (dciTools) {
    logger.info("[SDK:Tools] DCI search tools (memory_search, memory_read, memory_list) injected");
  }
}

// ── Live state surface (read-only getters — never snapshot) ──────────────────
// Consumers (tool-defs.js / tools.js) read `S._fileManager` etc. so a
// setSpecialists() call AFTER module load is always observed.
const S = {
  get _executor() {
    return _executor;
  },
  get _dataDir() {
    return _dataDir;
  },
  get _fileManager() {
    return _fileManager;
  },
  get _runResearch() {
    return _runResearch;
  },
  get _routineAgent() {
    return _routineAgent;
  },
  get _betaFeedback() {
    return _betaFeedback;
  },
  get _recallContext() {
    return _recallContext;
  },
  get _memoryMetadata() {
    return _memoryMetadata;
  },
  get _planProject() {
    return _planProject;
  },
  get _trackProgress() {
    return _trackProgress;
  },
  get _getActivePlan() {
    return _getActivePlan;
  },
  get _monitorSystems() {
    return _monitorSystems;
  },
  get _ameFacade() {
    return _ameFacade;
  },
  get _onDynamicInject() {
    return _onDynamicInject;
  },
  get _dciTools() {
    return _dciTools;
  },
};

module.exports = {
  S,
  execTool,
  purgeSessionMemories,
  setExecutor,
  setSpecialists,
  setLastModelUsed,
  getLastModelUsed,
  setDynamicInjectCallback,
  setDCITools,
  sessionWrittenKeys: _sessionWrittenKeys,
  __laneBAmeFacadeStats: () => ({ ameBindFailures: _ameBindFailures, warnedAmeBindFailure: _warnedAmeBindFailure }),
  __laneBSetAmeForTest: (v) => {
    _ameOverrideForTest = v;
  },
  __laneBRebindAmeFacadeForTest: () => {
    rebindAmeFacade();
  },
  __laneBResetAmeFacadeWarnForTest: () => {
    _warnedAmeBindFailure = false;
  },
  // [LaneB b25 2026-11-09] memory-integrity fail-open visibility (restored 2026-11-11)
  laneBRecallErrors,
  laneBMemoryWriteErrors,
  __laneBResetMemoryIntegrityStatsForTest,
};
