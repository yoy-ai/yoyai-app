/**
 * specialist-wiring.js — [AME C377] extracted verbatim from agent.js constructor
 * setImmediate specialist-wiring zone (was L165-283, 119 lines).
 *
 * Wires: FileAgent → RoutineAgent → setSpecialists → MemoryKeeper → TaskPlanner
 *        → MemoryMetadata → P2 stack → Phase 4a semantic → Phase 4b SCM
 *        → memory recall → NeuroMap.
 *
 * Factory returns the write-back handles (p2 / scm / envProbes / cascadeEngine /
 * transitionJournal) so the caller (SDKAgent) keeps ownership of its own state.
 * Zero behaviour change: original mutation order and try/catch semantics preserved.
 */
const logger = require("../logger");
const { setSpecialists } = require("./tools");
const { fileAgent: fileManager } = require("../file-agent");
const { routineAgent } = require("../routine-agent");
const { initMemoryKeeper, recall } = require("./specialists/memory-keeper");
const { MemoryMetadata } = require("../../memory/memory-metadata");
const { initTaskPlanner, planProject, trackProgress, getActivePlan } = require("./specialists/task-planner");
const generativeService = require("./generative-service");

function wireSpecialists(deps = {}) {
  const { dataDir = "", config = {}, memorySystem = null, userDataPath, identityCore } = deps || {};
  let p2 = null;
  let scm = null;
  let envProbes;
  let cascadeEngine;
  let transitionJournal;
  try {
    // Init FileAgent (Layer 1 path resolution + Layer 2 knowledge base)
    if (dataDir && !fileManager._ready) {
      fileManager.init(dataDir, config);
    }
    // Init RoutineAgent (only if DataDir available — scheduler needs a path)
    // Only init here if relay.js hasn't already — relay does a more complete init
    // with executionFn, ipcSend, telegramFn, toolExecutor
    if (dataDir && !routineAgent._ready) {
      routineAgent.init({ dataDir: dataDir });
    }
    // Safety net: ensure executionFn is always wired, even if relay init ran before YAR was ready
    // Without this, scheduled tasks fire silently with no output
    if (routineAgent._ready && typeof routineAgent.setExecutionFn === "function") {
      if (!routineAgent._scheduler?._executionFn) {
        console.warn("[SDKAgent] RoutineAgent has no executionFn — wiring fallback");
        // executionFn will be set by relay.js when it wires the notification bridge
        // This is a fallback for edge cases where relay init order was wrong
      }
    }
    // Specialist wiring removed — research/code/devils/systems are now direct LLM tools
    // BUT fileManager and routineAgent must still be wired into tools.js
    setSpecialists({ fileManager, routineAgent, recallContext: recall, planProject, trackProgress, getActivePlan });

    // Wire MemoryKeeper (core memory system — NOT specialist orchestra)
    if (memorySystem || dataDir) {
      initMemoryKeeper({
        memorySystem: memorySystem,
        fileManager,
        dataDir: dataDir,
        config: config,
      });
    }
    if (dataDir) {
      initTaskPlanner({ fileManager, config: config, dataDir: dataDir });
      // [Wave 10 Cleanup] Removed: initResearchCurator + scheduleWeekly — replaced by manage_schedule
    }
    // Instantiate MemoryMetadata index (Phase 1 — structured memory indexing)
    const memoryMetadata = dataDir ? new MemoryMetadata(dataDir) : null;
    if (memoryMetadata) logger.debug("[SDK:Agent] ✅ MemoryMetadata index ready");

    // Wire memoryMetadata into tools (second pass — created after first setSpecialists)
    if (memoryMetadata) setSpecialists({ memoryMetadata });
    // ── Phase 2 automatic memory triggers — 7 classes wired to this session ──
    // [AME C314] Extracted verbatim to ./p2-stack.js (7 classes + P1-b semantic wiring + C312 backfill seam)
    p2 = require("./p2-stack").buildP2Stack({
      // seam (C314)
      dataDir: dataDir,
      memoryMetadata,
      memorySystem: memorySystem,
      recall,
      logger,
    });

    // Specialist routing removed — tools are direct LLM calls now
    // setSpecialists() no longer needed — task-planner wired directly via require() import
    // [Wave 10] Removed: research-curator — replaced by manage_schedule

    // ── Phase 4a: Semantic Tools — [AME C313] extracted verbatim to ./semantic-init.js ──
    // (local BGE-M3 embedder boot + global wiring + semantic tool init; whole block non-fatal)
    const { initPhase4aSemantic } = require("./semantic-init"); // seam (C313)
    initPhase4aSemantic({
      dataDir: dataDir,
      memorySystem: memorySystem,
      fileManager,
      logger,
    });

    // ── Phase 4b: SCM (Semantic Context Management) — 7 components ──
    try {
      const { buildScmStack } = require("./scm-stack"); // seam (C308)
      scm = buildScmStack({
        dataDir: dataDir,
        memorySystem: memorySystem,
        fileManager,
        generativeService,
        p2: p2,
        logger,
      });

      // ── [Phase 3 Cleanup] Dead code removed ──
      // [V1 Cleanup] FactExtractor/EntityRegistry removed — Pure DCI handles fact extraction directly.
      // ── Memory Recall Service — Semantic + Temporal Recall ──
      // [AME C310] extracted verbatim to ./memory-recall-attach.js
      // (hybrid RRF search + MemoryRecallService attach; scm mutated by reference)
      const { attachMemoryRecall } = require("./memory-recall-attach");
      attachMemoryRecall({
        memorySystem: memorySystem,
        scm: scm,
        transitionJournal: transitionJournal,
        dataDir: dataDir,
        logger,
      });

      // ── Phase 4c/4d/4e: NeuroMap wiring — [AME C309] extracted verbatim to ./neuromap-init.js
      // (env probes + truth cascade + transition journal; handles re-bound below for downstream readers)
      const { buildNeuroMapStack } = require("./neuromap-init");
      const nmInit = buildNeuroMapStack({
        userDataPath: userDataPath,
        dataDir: dataDir,
        identityCore: identityCore,
        scm: scm,
        logger,
      });
      envProbes = nmInit.envProbes;
      cascadeEngine = nmInit.cascadeEngine;
      transitionJournal = nmInit.transitionJournal;

      logger.debug("[SDK:Agent] ✅ Phase 4b SCM initialized (7 components)");
    } catch (e4b) {
      logger.debug("[SDK:Agent] Phase 4b SCM init (non-fatal):", e4b.message);
      scm = null;
    }
  } catch (e) {
    logger.debug("[SDK:Agent] Specialist wiring error (non-fatal):", e.message);
  }
  return { p2, scm, envProbes, cascadeEngine, transitionJournal };
}

module.exports = { wireSpecialists };
