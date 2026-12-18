"use strict";
// scm-stack.js — [AME C308] Phase 4b SCM construction + GenerativeService wiring
// Extracted VERBATIM from agent.js L359-393 (constructor Phase 4b try body).
// Factory form: builds the 5-component SCM stack + wires GenerativeService + P2 lessonExtractor.
// All 5 class imports migrated here (constructor-only usage in agent.js).

const { MissionTracker } = require("./mission-tracker");
const { ImportanceScorer } = require("./importance-scorer");
const { GraduatedSummarizer } = require("./graduated-summarizer");
const { QualityGuardian } = require("./quality-guardian");
const { SessionBridge } = require("./session-bridge");

function buildScmStack({ dataDir, memorySystem, fileManager, generativeService, p2, logger }) {
  const embeddingService = require("../../memory/local-embedder"); // local BGE-M3 only

  const scm = {
    missionTracker: new MissionTracker({ embeddingService, dataDir }),
    importanceScorer: new ImportanceScorer({ embeddingService }),
    graduatedSummarizer: new GraduatedSummarizer(),
    qualityGuardian: new QualityGuardian(),
    sessionBridge: new SessionBridge({ dataDir }),
  };

  // P2: Wire fileManager to DCI memory tools for KB previews in memory_search
  try {
    if (memorySystem && typeof memorySystem.setFileManager === "function") {
      memorySystem.setFileManager(fileManager);
      logger.debug("[SDK:Agent] ✅ P2: FileManager wired to DCI tools for unified search");
    }
  } catch (_) {
    /* non-fatal — KB previews are supplementary */
  }

  // Wire GenerativeService into GraduatedSummarizer + SessionBridge
  generativeService.init();
  scm.graduatedSummarizer.setGenerativeService(generativeService);
  scm.sessionBridge.setGenerativeService(generativeService);
  scm.importanceScorer.setGenerativeService(generativeService);
  scm.generativeService = generativeService;
  if (p2 && p2.lessonExtractor) {
    p2.lessonExtractor.setGenerativeService(generativeService);
  }
  logger.debug(
    "[SDK:Agent] ✅ GenerativeService initialized (" +
      (generativeService.isReady ? generativeService._provider + "/" + generativeService._model : "regex fallback") +
      ")",
  );

  return scm;
}

module.exports = { buildScmStack };
