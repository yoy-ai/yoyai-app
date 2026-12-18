"use strict";

// [CC-54 carve b1520] Extracted verbatim from agent-run-inner.js runInner §3
// ("V6: window-size-agnostic memory — the archive is the truth").
// Zero behaviour change: identical guards, identical order, identical
// logger.debug strings, identical fail-closed catch. Returns the history
// array — the SAME reference when the archive adds nothing, so the call site
// assignment is a no-op in that case.
//
// Boss requirement, verbatim: "轉做細啲 context window 就薄啲，返去 1 million
// 就應該要有返之前嘅 history — 唔可以乜都唔記得開始 build 返".
function rehydrateHistory({ history, topicContext, dataDir, contextProfile, contextWindow, logger }) {
  try {
    const _hp = require("./history-projection");
    const _tid = topicContext?.id;
    if (_hp.isProjectionEnabled() && _tid && dataDir && Array.isArray(history)) {
      const _topicsRoot = require("../paths").getPath("topics", dataDir);
      const _st = _hp.stats(_topicsRoot, _tid);
      const _earliest = history.length ? history[0].timestamp || history[0].ts || 0 : Infinity;
      // Only rehydrate when the archive actually reaches further back.
      if (_st.records > 0 && _st.firstTs < (_earliest || Infinity)) {
        const _aco = require("./aco");
        const _budget = _aco.calculateBudget(contextWindow, contextProfile || "balanced");
        // Structured rendering (P4) is opt-in per instance: it replaces many
        // per-record cards with one richer card per segment. Safer default off
        // until a rollout is signed off (P8).
        const _structured =
          String(process.env.YOY_MEMORY_STRUCTURED || "")
            .trim()
            .toLowerCase() === "on";
        const _rh = _hp.rehydrate(_topicsRoot, _tid, _budget, { structured: _structured });
        if (_rh.messages.length) {
          // Anything newer than the archive's last record has not been archived
          // yet (archive is written during compression) — keep it verbatim.
          const _tail = history.filter((m) => {
            const t = (m && (m.timestamp || m.ts)) || 0;
            return t > _st.lastTs;
          });
          if (_rh.messages.length + _tail.length > history.length) {
            logger.debug(
              `[ACO/V6] rehydrated ${_rh.messages.length} archived + ${_tail.length} live message(s) for "${_tid}" (archive ${_st.records}, budget ${_budget})`,
            );
            history = [..._rh.messages, ..._tail];
          }
        }
      }
    }
  } catch (_hyErr) {
    logger.debug(`[ACO/V6] rehydrate skipped: ${_hyErr.message}`);
  }
  return history;
}

module.exports = { rehydrateHistory };
