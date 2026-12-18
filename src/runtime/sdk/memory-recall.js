// ── Memory recall (DCI Graph + Semantic + BM25) ── extracted from agent.js _runInner (AME C282, zero behaviour change) ──
// Query-aware memory search inside the recall Promise.all. Reads text/_isTrivial/
// _recallGate/_qaBench (settled before Promise.all); returns the results (or null)
// — the caller assigns them to _memorySearchResults AFTER the await.
// Adaptive limit + qa-benchmark suppression + gates + try/catch semantics unchanged.
const logger = require("../logger");

async function runMemoryRecall(agent, { text, _isTrivial, _recallGate, _qaBench, _stageT }) {
  let _results = null;
        if (
          agent.memorySystem &&
          typeof agent.memorySystem.searchMemories === "function" &&
          text &&
          text.trim().length > 5 &&
          !_isTrivial &&
          _recallGate.recall
        ) {
          try {
            // Adaptive limit 2026-09-09 (Boss directive): no more hardcoded 8.
            // Query complexity → result budget: simple→4, standard→8, complex→12.
            const _qLen = text.trim().length;
            const _hasQuestion = text.includes("?");
            const _multiClause = /,| and | then |同|然後|跟住/.test(text);
            const _adaptiveLimit = _qLen <= 30 && !_hasQuestion ? 4 : _qLen > 80 || _multiClause ? 12 : 8;
            // [W45-A 2026-10-17] A-class benchmark isolation: qa-benchmark runs must
            // not inject persistent-memory hits ("this morning's answer was X" poisoned
            // 2 GAIA tasks). The qaRoute flag travels in the message payload → relay
            // → agent opts; when set, skip DCI recall entirely (fresh-topic + clearChat
            // only cleared chat history, NOT the DCI corpus injection).
            // [W50-FIX] _qaBench declared above (function scope)
            if (_qaBench) {
              logger.debug("[YAR:MemorySearch] qa-benchmark mode — DCI recall suppressed");
            } else {
              _results = await agent.memorySystem.searchMemories(text, { limit: _adaptiveLimit });
              _stageT.memDone = Date.now(); // [speed-p1 C69] memory-arm sub-clock (arm counterfactual: memT = memDone-recallStart)
              if (_results && _results.length > 0) {
                logger.debug(
                  `[YAR:MemorySearch] Found ${_results.length} results for: "${text.slice(0, 60)}"`,
                );
                try {
                  require("./learning-event-bridge").notifyLearningEvent("memory_search", {
                    summary: `Searched ${_results.length} memories`,
                    count: _results.length,
                  });
                } catch (e) {
                  console.debug("[memory-recall] learning-event notify skipped:", e && e.message);
                }
              }
            } // [W45-A] close else (non-benchmark path)
          } catch (e) {
            logger.debug(`[YAR:MemorySearch] Non-fatal: ${e.message}`);
          }
        }
  return _results;
}

module.exports = { runMemoryRecall };
