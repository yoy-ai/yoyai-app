// [AME u264 f0209 seam-8] Extracted VERBATIM from agent-run-inner.js L1097-L1132 (36L,
// zone sha1 a2e4138e1bad, zero behaviour change). Provider think-depth reset +
// cold-start empty-completion guard + task-card gate.
//
// Contract:
//   - plain (non-async) function: the island has 0 await / 0 throw / 0 return, so the
//     caller needs NO await and scheduling stays byte-identical;
//   - invoked with .call(this): the island reads `this.config?.visibility` and passes
//     `ctx: this` to raiseColdStartEmptyCompletion;
//   - owns no requires: ./cold-start-guard and ./task-card-gate are required inline
//     inside the island, exactly as before;
//   - returns { fullText, taskCard } — the caller keeps ownership of both (fullText is a
//     writable `let` in the caller and is reassigned from the return value).

function applyProviderResetAndTaskCard({
  provider,
  setZaiThinkingDepth,
  setCompatThinkingDepth,
  _streamCompletedCleanly,
  _streamError,
  toolsUsed,
  _fullTextIsError,
  fullText,
  _cascadeAttempt,
  MAX_CASCADE_ATTEMPTS,
  selected,
  modelName,
  _actionLedger,
  t0,
  _milestones,
}) {
    if (provider === "zai" || provider === "zai-coding") {
      setZaiThinkingDepth(0);
    }
    setCompatThinkingDepth(provider, 0);

    // ── COLD-START EMPTY COMPLETION GUARD (ROOT CAUSE FIX) ──
    // Extracted to ./cold-start-guard (AME C331) — predicate, log text and
    // the cold-start sentinel are verbatim; the outer catch's retryable-regex
    // contract at the bottom of this method is unchanged.
    const _csg = require("./cold-start-guard");
    if (
      _csg.isEmptyCompletion({
        _streamCompletedCleanly,
        _streamError,
        toolsUsed,
        _fullTextIsError,
        fullText,
        _cascadeAttempt,
        MAX_CASCADE_ATTEMPTS,
      })
    ) {
      _csg.raiseColdStartEmptyCompletion({ ctx: this, selected, provider, modelName });
    }

    // ── [過程可見度 P1 2026-10-23] 任務摘要卡（spec: agent-visibility-spec-v1.md）
    // [AME C417] gate extracted VERBATIM to ./task-card-gate.js (zone sha1 4a7177cb584a61d0, zero behaviour change).
    const _tcg = require("./task-card-gate").buildTaskCardGate({
      toolsUsed,
      ledger: _actionLedger,
      t0,
      milestones: _milestones,
      visibility: this.config?.visibility,
      fullText,
    });
    fullText = _tcg.fullText;
    const _taskCard = _tcg.taskCard;

  return { fullText, taskCard: _taskCard };
}

module.exports = { applyProviderResetAndTaskCard };
