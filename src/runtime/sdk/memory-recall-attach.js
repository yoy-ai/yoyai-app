// [AME C310] Memory Recall Service attach — extracted VERBATIM from agent.js L363-387.
// Mutates scm.memoryRecallService by reference (same object identity as agent.js this._scm).
// Call point: inside Phase 4b SCM try-block, between buildScmStack() and buildNeuroMapStack().
const { MemoryRecallService } = require("./memory-recall-service");

function attachMemoryRecall({ memorySystem, scm, transitionJournal, dataDir, logger }) {
  // ── Memory Recall Service — Semantic + Temporal Recall ──
  try {
    // Wave C: hybrid RRF search (vector + ripgrep) when both engines exist
    let hybridSearch = null;
    try {
      const { HybridSearch } = require("../../memory-dci-pure/hybrid-search");
      const dciSemantic = memorySystem?.semantic || memorySystem?.semanticSearch?._semantic || null;
      const dciStore = memorySystem?.store || scm?.store || null;
      if (dciSemantic && dciStore) {
        hybridSearch = new HybridSearch({ semantic: dciSemantic, store: dciStore });
        logger.debug("[SDK:Agent] ✅ HybridSearch (RRF) initialized");
      }
    } catch (hsErr) {
      logger.debug("[SDK:Agent] HybridSearch init skipped: " + hsErr.message);
    }
    scm.memoryRecallService = new MemoryRecallService({
      semanticSearch: memorySystem?.semanticSearch || null,
      transitionJournal: transitionJournal || null,
      dataDir: dataDir,
      hybridSearch,
    });
    logger.debug("[SDK:Agent] ✅ MemoryRecallService initialized (semantic + temporal recall)");
  } catch (mrsErr) {
    logger.debug("[SDK:Agent] MemoryRecallService init (non-fatal):", mrsErr.message);
  }
}

module.exports = { attachMemoryRecall };
