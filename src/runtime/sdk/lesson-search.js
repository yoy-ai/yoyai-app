// ── Semantic lesson search (dci_lessons index) ── extracted from agent.js _runInner (AME C284, zero behaviour change) ──
// Arm-3 of the recall Promise.all. Reads text/_isTrivial/_recallGate/_qaBench
// (settled before Promise.all); returns lesson hits (or null) — the caller assigns
// them to _lessonSearchResults AFTER the await. Gates + try/catch semantics unchanged.
const logger = require("../logger");

async function runLessonSearch(agent, { text, _isTrivial, _recallGate, _qaBench, _stageT }) {
  let _results = null;

  // ── [P1-b] Semantic LESSON search — meaning-match against dci_lessons index ──
  // Pre-searched here (async-safe) so buildSystemPrompt stays synchronous.
  // Misses trivial messages (no lesson value) and short inputs.
  if (
    agent.memorySystem?.semanticSearch &&
    typeof agent.memorySystem.semanticSearch.searchLessons === "function" &&
    text &&
    text.trim().length > 5 &&
    !_isTrivial &&
    _recallGate.recall &&
    // [W50-FIX 2026-10-18] benchmark isolation part 2: semantic LESSON hits are the
    // second memory channel ("solved this earlier today") — suppress them too.
    !_qaBench
  ) {
    try {
  _results = await agent.memorySystem.semanticSearch.searchLessons(text, 3);
  _stageT.lessDone = Date.now(); // [speed-p1 C69] lesson-arm sub-clock
  if (_results && _results.length > 0) {
    logger.debug(
      `[YAR:LessonSearch] ${_results.length} semantic lesson matches for: "${text.slice(0, 50)}"`,
    );
  }
    } catch (e) {
  logger.debug(`[YAR:LessonSearch] Non-fatal: ${e.message}`);
    }
  }
  return _results;
}

module.exports = { runLessonSearch };
