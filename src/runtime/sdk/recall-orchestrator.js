// =====================================================================
// [AME u264 seam-2] Recall orchestration - lifted out of agent-run-inner.js
// Zone L244-L285 (42L) lifted BYTE-VERBATIM from src/runtime/sdk/agent-run-inner.js
// (zone sha1 1864641440b5856e359051b7b781b9d0ecce0da0) - zero behaviour change.
//
// CONTRACT (why this seam is not a plain verbatim move): the zone assigns 3
// OUTER `let`s of runInner - compressedHistory, _memorySearchResults,
// _lessonSearchResults. Those three remain declared in the host; this module
// returns their final values and the host writes them back (value-return
// contract). Everything else - `this`, the _stageT clock ticks,
// RECALL_BUDGET_MS, the Promise.all fan-out and both budget warnings - is
// byte-identical to the pre-split zone.
//
// `this` contract: call as runRecallOrchestration.call(hostObj, ctx) so the
// zone's runGsCompression(this, ...) / runMemoryRecall(this, ...) /
// runLessonSearch(this, ...) keep their original receiver.
// =====================================================================
const { runGsCompression } = require("./gs-history-compression");
const { runMemoryRecall } = require("./memory-recall");
const { runLessonSearch } = require("./lesson-search");

async function runRecallOrchestration(ctx) {
  const { _stageT, text, _isTrivial, _recallGate, _qaBench, cleanHistory, acoResult, freshSession, topicContext, logger } = ctx;
  let compressedHistory = ctx.compressedHistory;
  let _memorySearchResults = ctx.memorySearchResults;
  let _lessonSearchResults = ctx.lessonSearchResults;
  _stageT.recallStart = Date.now(); // [speed-p1] recall sub-clock
  // ── RECALL BUDGET — 2026-10-28 (Boss: "no response, minutes of silence") ──
  // This await sat BEFORE the progress watchdog was even created, so any stall
  // inside recall was invisible to every guard in the system. Traces proved it:
  //   Brian 12:15:39 last log (memory_search) → 12:19:30 next log = 231 s of
  //   absolute silence, no timeout, no cascade, no warning. The client gave up
  //   first. Recall is an OPTIMISATION: if it cannot finish in budget, answer
  //   with what we have and say so, never block the turn.
  // Slow closures keep running and still assign their results (harmless: this
  // turn's prompt is already being assembled).
  const RECALL_BUDGET_MS =
    Number(process.env.YOY_RECALL_BUDGET_MS) > 0 ? Number(process.env.YOY_RECALL_BUDGET_MS) : 10000;
  const _recallAll = Promise.all([
    (async () => {
      // [speed-p1 AME C67] GS history compression overlapped into the recall window.
      // [AME C281] Extracted verbatim to ./gs-history-compression.js (zero behaviour change).
      const _gs = await runGsCompression(this, { cleanHistory, acoResult, freshSession, topicContext, _stageT });
      if (_gs) compressedHistory = _gs;
    })(),
    (async () => {
      // [AME C282] Extracted verbatim to ./memory-recall.js (zero behaviour change).
      const _r = await runMemoryRecall(this, { text, _isTrivial, _recallGate, _qaBench, _stageT });
      if (_r) _memorySearchResults = _r;
    })(),
    (async () => {
      // [AME C284] Extracted verbatim to ./lesson-search.js (zero behaviour change).
      const _l = await runLessonSearch(this, { text, _isTrivial, _recallGate, _qaBench, _stageT });
      if (_l) _lessonSearchResults = _l;
    })(),
  ]);
  const _recall = await require("./recall-budget").withBudget(_recallAll, RECALL_BUDGET_MS, (_ms, err) =>
    logger.warn(`[SDK:Agent] ⚠️ Recall failed after the budget expired: ${err && err.message}`),
  );
  if (_recall.timedOut) {
    // Never a silent catch: name the budget, the elapsed time and the consequence.
    logger.warn(
      `[SDK:Agent] ⏱ Recall exceeded ${Math.round(_recall.elapsedMs / 1000)}s — answering without the remaining memory context (turn continues, recall keeps warming)`,
    );
  } else if (_recall.error) {
    logger.warn(`[SDK:Agent] ⚠️ Recall failed (non-fatal): ${_recall.error.message}`);
  }
  _stageT.recallDone = Date.now(); // [speed-p1] recall complete (parallel since C66)
  return { compressedHistory, _memorySearchResults, _lessonSearchResults };
}

module.exports = { runRecallOrchestration };
