/**
 * AME — Autonomous Mission Engine (facade)
 *
 * One import surface for the whole engine. Waves:
 *   G1 MissionStore       — durable ledger + cursor + lock + journal
 *   G2 ContinuationDriver — cross-session auto-relay loop
 *   G3 ContextWindowRegistry + WorkingSetCompiler + token-estimator
 *   G4 ReentryProtocol    — re-entry brief + human-gate
 *   G5 reentry-inject     — DNA → system prompt wiring
 *   G6 UnitExecutor       — OODA unit loop (park-don't-stall)
 *   G7 SessionBoundary    — checkpoint & handoff
 *   G8 continuation-host  — runtime composition root
 *   G8a MissionPlanner    — objective → plan DAG + confirmation gate
 *   G10 MissionScheduler  — event-driven continuation chain (completion-triggered, not timer)
 *   G11 runtime-bridge    — wire the engine into the live runtime TaskScheduler
 *                           (telegram/desktop autonomous, zero hand-holding)
 *
 * Usage (embeddable):
 *   const ame = createAME({ dataDir });
 *   const plan = await ame.planObjective("Translate 4 sites into 11 languages");
 *   // …user confirms…
 *   ame.openMission("m1") // then materialise + runMission
 *
 * Runtime wiring (G11):
 *   const host = ame.attachMissions(runtimeScheduler, { getRun });
 *   host.run({ missionId: "m1" });          // self-driving chain
 *   ame.resumeActiveMissions(host);          // boot resume of ACTIVE missions
 */

const path = require("path");

const { MissionStore, UNIT_STATUS, MISSION_STATUS, STALE_LOCK_MS } = require("./mission-store");
const { ContinuationDriver, DRIVE_RESULT } = require("./continuation-driver");
const { UnitExecutor, OUTCOME, normaliseOutcome } = require("./unit-executor");
const SB = require("./session-boundary");
const { MissionPlanner, validatePlan, heuristicDecompose, materialise } = require("./mission-planner");
const { WorkingSetCompiler } = require("./working-set-compiler");
const { ContextWindowRegistry } = require("./context-window-registry");
const { ReentryProtocol, GATE: REENTRY_GATE } = require("./reentry-protocol");
const { getReentryInjection, missionsDirFor } = require("./reentry-inject");
const { runMission, classifyGate, GATE } = require("./continuation-host");
const { MissionScheduler, DECISION } = require("./mission-scheduler");
const {
  MISSION_KIND,
  isMissionTask,
  MissionHost,
  createMissionAwareExecutionFn,
  installMissionSupport,
  resumeActiveMissions,
} = require("./runtime-bridge");
const { runStep0Preflight, CHECKS: STEP0_CHECKS } = require("./step0-preflight");
const { recordLearning, getRelevantPatterns } = require("./learn-recorder");
const { recordTick, summarizeMetrics } = require("./metrics-recorder");
const { auditLedger } = require("./ledger-audit");
const { verifyHandoff } = require("./handoff-verify");
const { lintMissionsDir } = require("./mission-hygiene");
// AME v2 Wave 4.1 — the ignition wire: first production consumer of every
// Wave 0-3 API (preflight, work scan, fence, learning, audit, metrics).
const { runTick, scanRunnableWork, DECISION: TICK_DECISION, EXIT: TICK_EXIT } = require("./ame-tick-entry");

/**
 * Factory: build an AME instance bound to a profile data dir.
 * @param {object} opts
 * @param {string} opts.dataDir
 */
function createAME(opts = {}) {
  const dataDir = opts.dataDir || "";
  const missionsDir = dataDir ? missionsDirFor(dataDir) : null;
  return {
    missionsDir,
    planner: new MissionPlanner(opts.planner || {}),
    planObjective: (objective, hints) => new MissionPlanner(opts.planner || {}).plan(objective, hints),
    materialise,
    openMission: (id) => new MissionStore({ dir: path.join(missionsDir, id), id }),
    runMission,
    scheduleMission: (missionId, run, schedOpts = {}) =>
      new MissionScheduler({ dir: path.join(missionsDir, missionId), run, ...schedOpts }),
    buildReentry: () =>
      dataDir
        ? getReentryInjection(dataDir)
        : { missionId: null, injection: "", gate: { gate: "none", escalate: false, units: [] } },
    // G11 — runtime wiring
    attachMissions: (scheduler, hostOpts = {}) => installMissionSupport(scheduler, { missionsDir, ...hostOpts }),
    resumeActiveMissions: (host, resumeOpts = {}) => resumeActiveMissions(host, { missionsDir, ...resumeOpts }),
  };
}

module.exports = {
  runStep0Preflight,
  STEP0_CHECKS,
  // factory
  createAME,
  // G1
  MissionStore,
  UNIT_STATUS,
  MISSION_STATUS,
  STALE_LOCK_MS,
  // G2
  ContinuationDriver,
  DRIVE_RESULT,
  // G3
  WorkingSetCompiler,
  ContextWindowRegistry,
  // G4
  ReentryProtocol,
  REENTRY_GATE,
  // G5
  getReentryInjection,
  missionsDirFor,
  // G6
  UnitExecutor,
  OUTCOME,
  normaliseOutcome,
  // G7
  SessionBoundary: SB,
  // G8
  runMission,
  classifyGate,
  GATE,
  // G8a
  MissionPlanner,
  validatePlan,
  heuristicDecompose,
  materialise,
  // G10
  MissionScheduler,
  DECISION,
  // G11
  MISSION_KIND,
  isMissionTask,
  MissionHost,
  createMissionAwareExecutionFn,
  installMissionSupport,
  resumeActiveMissions,
  // (Wave 0 exports runStep0Preflight / STEP0_CHECKS are declared once at the
  // top of this map — they were duplicated here, which is a real lint error
  // [noDuplicateObjectKeys]; removed in Wave 4.1.)
  // AME v2 Wave 2 (learning loop)
  recordLearning,
  getRelevantPatterns,
  recordTick,
  summarizeMetrics,
  diseaseLedger: require("./disease-ledger"),
  // AME v2 Wave 3 (flow & quality)
  auditLedger,
  verifyHandoff,
  agentHandoff: require("./agent-handoff"),
  lintMissionsDir,
  // AME v2 Wave 4.1 (tick entry — the missing production call site)
  runTick,
  scanRunnableWork,
  TICK_DECISION,
  TICK_EXIT,
};
