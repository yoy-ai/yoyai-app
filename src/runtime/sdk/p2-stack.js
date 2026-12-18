// [AME C314] Extracted verbatim from agent.js constructor _p2 wiring (was L217-241).
// Phase 2 automatic memory triggers — 7 classes wired to this session.
// Factory-return-handle (C308 precedent): returns null when dataDir/memoryMetadata
// missing — caller keeps this._p2 = null semantics (agent.js L166 pre-init).
const FailureDetector = require("./memory/FailureDetector");
const LessonExtractor = require("./memory/LessonExtractor");
const OutcomeLearning = require("./memory/OutcomeLearning");
const PreferenceConsolidator = require("./memory/PreferenceConsolidator");
const SessionMemoryLoader = require("./memory/SessionMemoryLoader");
const SessionContextManager = require("./memory/SessionContextManager");

function buildP2Stack({ dataDir, memoryMetadata, memorySystem, recall, logger }) {
  if (!dataDir || !memoryMetadata) return null;
  const sessionCtx = new SessionContextManager(dataDir, memoryMetadata);
  const memoryLoader = new SessionMemoryLoader(dataDir, recall, memoryMetadata);
  const p2 = {
    failureDetector: new FailureDetector(dataDir, memoryMetadata),
    lessonExtractor: new LessonExtractor(dataDir, memoryMetadata),
    outcomeLearning: new OutcomeLearning(dataDir),
    preferenceConsolidator: new PreferenceConsolidator(dataDir),
    memoryLoader,
    sessionCtx,
  };
  // [P1-b] Wire semantic index into LessonExtractor — lessons get
  // embedded at write time → semantic recall by meaning, not just keywords
  const p2Semantic = memorySystem?.semanticSearch || null;
  if (p2Semantic && typeof p2Semantic.embedLesson === "function") {
    p2.lessonExtractor.setSemanticIndex(p2Semantic);
    logger.debug("[SDK:Agent] ✅ LessonExtractor → semantic index wired (P1-b)");

    const { scheduleLessonBackfill } = require("./lesson-backfill-scheduler"); // seam (C312)
    scheduleLessonBackfill({ semantic: p2Semantic, dataDir, logger });
  }
  p2.sessionCtx.startSession();
  logger.debug("[SDK:Agent] ✅ Phase 2 memory classes wired (7 classes)");
  return p2;
}

module.exports = { buildP2Stack };
