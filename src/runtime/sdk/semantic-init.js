/**
 * [AME C313] Phase 4a semantic tools init — extracted verbatim from agent.js
 * constructor (was L247-281). Behaviour preserved:
 *   - local BGE-M3 embedder (no API key, no cloud calls — Boss directive Aug 2026),
 *   - assigned to global.localEmbedder so DCI Pure semantic search can access it
 *     (re-assigned after async initialize completes),
 *   - async init failures non-fatal; whole block non-fatal (catch e4a) — the
 *     agent always boots even if the embedder stack breaks,
 *   - semanticSearch / knowledgeBase null-safe fallbacks.
 */
const { initSemanticTools } = require("./semantic-tools");

function initPhase4aSemantic({ dataDir, memorySystem, fileManager, logger }) {
  try {
    // Local BGE-M3 embedder — no API key, no cloud calls (Boss directive Aug 2026)
    const embeddingService = require("../../memory/local-embedder");
    // CRITICAL: Assign to global so DCI Pure semantic search can access it
    global.localEmbedder = embeddingService;
    try {
      if (!embeddingService._ready) {
        embeddingService
          .initialize(dataDir)
          .then(() => {
            logger.debug("[SDK:Agent] Local BGE-M3 embedder ready (free, no API key)");
            global.localEmbedder = embeddingService; // Re-assign after init completes
          })
          .catch((e) => logger.debug("[SDK:Agent] Local embedder init (async):", e.message));
      }
    } catch (embedInitErr) {
      logger.debug("[SDK:Agent] Local embedder init error (non-fatal):", embedInitErr.message);
    }

    const semanticSearch = memorySystem?.semanticSearch || null;
    const knowledgeBase = memorySystem?.knowledgeBase || fileManager?.knowledgeBase || null;
    initSemanticTools({
      embeddingService,
      semanticSearch,
      knowledgeBase,
      dataDir,
    });
    logger.debug("[SDK:Agent] ✅ Phase 4a semantic tools initialized");

    // [Legacy V2 Cleanup] V2 DCI init block removed — Pure DCI handles its own initialization
  } catch (e4a) {
    logger.debug("[SDK:Agent] Phase 4a init (non-fatal):", e4a.message);
  }
}

module.exports = { initPhase4aSemantic };
