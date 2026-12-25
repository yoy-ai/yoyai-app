const { DEFAULT_CONTEXT_WINDOW } = require("./context-defaults");
// ── GS history compression ── extracted from agent.js _runInner (AME C281, zero behaviour change) ──
// [speed-p1 AME C67] GS history compression overlapped into the recall window.
// Reads cleanHistory/acoResult (settled before Promise.all); returns the trimmed
// history (or null) — the caller assigns it to compressedHistory AFTER the await.
// Gate + try/catch semantics unchanged per-block.
const logger = require("../logger");

// ── Single-owner helpers (debt/complexity: CC 57 → ≤30, zero behaviour change) ──
// Every helper below was an inline nested scope of runGsCompression (AME C281);
// extracted 1:1 — same gate order, same catch boundaries, same literals, same
// fire-and-forget semantics. No threshold raised, no eslint-disable added.

/** Archive-first: append cleanHistory to the PERMANENT layer BEFORE any fold. */
function _archiveFirst(agent, cleanHistory, topicContext) {
  // ── V6 Archive-First: PERMANENT LAYER, written BEFORE any fold ──
  // Order matters and is the whole point: if the archive write fails we
  // still fold (today's behaviour, no worse), but if fold runs first the
  // originals are already gone. Appending first means every message that
  // B4 is about to compress already exists forever on disk, so switching
  // to a smaller window and back to a bigger one can never lose memory.
  try {
    const _hp = require("./history-projection");
    const _tid = topicContext?.id;
    if (_hp.isProjectionEnabled() && _tid && agent.dataDir) {
      const _topicsRoot = require("../paths").getPath("topics", agent.dataDir);
      const _arc = _hp.appendToArchive(_topicsRoot, _tid, cleanHistory);
      if (!_arc.ok) {
        logger.warn(`[ACO/V6] archive write FAILED for "${_tid}": ${_arc.reason}`);
      } else if (_arc.appended > 0) {
        logger.debug(`[ACO/V6] archived ${_arc.appended} raw message(s) for "${_tid}" (total ${_arc.total})`);
      }
    }
  } catch (_arcErr) {
    logger.debug(`[ACO/V6] archive skipped: ${_arcErr.message}`);
  }
}

/** Projection switch: true when the archive-first projection layer is enabled. */
function _isProjectionEnabled() {
  try {
    return require("./history-projection").isProjectionEnabled();
  } catch (_) {
    return false;
  }
}

/** Legacy mode only (projection OFF): preserve the pre-V6 B4 write-back path. */
function _legacyB4WriteBack(agent, gsResult, topicContext) {
  try {
    const _topicId = topicContext?.id;
    if (_topicId && agent.dataDir && gsResult?.messages?.length) {
      const _p = require("path");
      const _histFile = _p.join(require("../paths").getPath("topics", agent.dataDir), _topicId, "history.json");
      const _compacted = agent._scm.graduatedSummarizer.buildCompactedHistory(gsResult.messages, {
        keepRecent: Math.max(10, gsResult.zoneCounts?.full || 30),
        topicId: _topicId,
      });
      if (_compacted.foldedCount > 0) {
        const _wb = agent._scm.graduatedSummarizer.writeBackHistory({
          historyFile: _histFile,
          compacted: _compacted.compacted,
          compactedThroughTs: _compacted.compactedThroughTs || 0,
        });
        if (_wb.ok) {
          logger.info(
            `[ACO/B4] Disk history compacted for "${_topicId}": ${_wb.bytesBefore}→${_wb.bytesAfter} bytes (${_compacted.foldedCount} folded)`,
          );
        }
      }
    }
  } catch (_b4e) {
    logger.debug(`[ACO/B4] write-back skipped: ${_b4e.message}`);
  }
}

/** Dispatch the fold decision: skip when projection ON, legacy write-back when OFF. */
function _foldHistory(agent, gsResult, topicContext) {
  // ── V6 ARCHIVE-FIRST: no destructive B4 write-back ─────────
  // The append-only archive is the source of truth. Writing a folded
  // gs_summary back into history.json permanently changed the source
  // view and made 1M -> 200K -> 1M restoration impossible. The live
  // request already receives the compressed projection above; the next
  // turn rehydrates the projection from archive.jsonl. Keep history.json
  // as the conversation event log and never replace it with a fold.
  if (_isProjectionEnabled()) {
    logger.debug(
      `[ACO/V6] destructive B4 write-back skipped for "${topicContext?.id || "?"}"; archive is authoritative`,
    );
    return;
  }
  // Legacy mode only: preserve the pre-V6 write-back path.
  _legacyB4WriteBack(agent, gsResult, topicContext);
}

/** [Token Audit V3 P1-2] Record compression cost to budget ledger. Fire-and-forget. */
function _recordCompressionCost(agent, gsResult) {
  if (!gsResult.stats) return;
  // [C773] METERING TRUTH — the ledger may only carry real provider
  // traffic. The previous formula billed (charsIn + charsOut)/2.5,
  // i.e. the size of the ENTIRE history including the FULL zone that
  // is never sent to any model, and it re-billed that same total on
  // EVERY turn while the compression cache served the actual calls
  // for free. Measured on HugoDay's real 246-message history:
  // 674,348 tokens recorded vs 111,068 chars actually sent to the
  // provider = 6.07x phantom inflation. On a 500K pro_basic budget
  // one single long-history turn exhausted the month and pushed a
  // paying user onto the local model. Record only what was sent.
  const ru = gsResult.stats.realUsage;
  const realTokens = ru ? Math.ceil((ru.llmInputChars + ru.llmOutputChars) / 2.5) : 0;
  if (realTokens > 0) {
    const realModel = ru.model || agent.config?.model || "summarizer";
    agent
      ._getTokenBudget()
      .then((b) =>
        b ? b.recordUsage(realTokens, realModel, "graduated_summarizer", { requestClass: "internal" }) : null,
      )
      .catch((e) => console.warn("[AGENT] fire-and-forget step failed:", e?.message || e));
  }
}

/** Debug summary line for the zone layout (and any ACO trim). */
function _logZoneCounts(cleanHistory, gsResult, trimResult) {
  logger.debug(
    "[GraduatedSummarizer] " +
      cleanHistory.length +
      " msgs → zones: " +
      "Full=" +
      gsResult.zoneCounts.full +
      " Condensed=" +
      gsResult.zoneCounts.condensed +
      " " +
      "Summary=" +
      gsResult.zoneCounts.summary +
      " Topic=" +
      gsResult.zoneCounts.topic +
      (trimResult.removedCount > 0 ? " | ACO trimmed " + trimResult.removedCount + " oldest" : ""),
  );
}

/** Summarize → trim → archive → fold-dispatch → meter → log. Returns trimmed history. */
async function _processAndArchive(agent, { cleanHistory, acoResult, topicContext, _stageT }) {
  // Step 1: GraduatedSummarizer compresses by message position
  _stageT.gsStart = Date.now(); // [speed-p1] GS sub-clock (C67)
  const gsResult = await agent._scm.graduatedSummarizer.processMessages({
    messages: cleanHistory,
    contextWindow: agent._contextWindow || DEFAULT_CONTEXT_WINDOW,
    // [CTX-V3 2026-12-21] The profile lives at config.context.profile (written
    // by security-config-handlers.js:314). The old read of config.contextProfile
    // was always undefined -> graduated summarizer sized every zone for
    // "balanced" no matter what the user picked (verified: 18 configs had
    // context.profile, 0 had contextProfile).
    acoTier: agent.config?.context?.profile || agent.config?.contextProfile || "balanced",
  });
  _stageT.gsDone = Date.now(); // [speed-p1] GS done (overlapped since C67)

  if (!gsResult?.messages || gsResult.messages.length === 0) return null;

  // Step 2: ACO trims oldest messages to fit char budget
  const aco = require("./aco");
  const maxChars = acoResult.maxHistoryChars || acoResult.budgetChars || Infinity;
  const trimResult = aco.trimToFitBudget(gsResult.messages, maxChars);
  const _compressed = trimResult.trimmed;

  _archiveFirst(agent, cleanHistory, topicContext);
  _foldHistory(agent, gsResult, topicContext);
  _recordCompressionCost(agent, gsResult);
  _logZoneCounts(cleanHistory, gsResult, trimResult);
  return _compressed;
}

async function runGsCompression(agent, { cleanHistory, acoResult, freshSession, topicContext, _stageT }) {
  let _compressed = null;
  // [speed-p1 AME C67] GS history compression overlapped into the recall window.
  // Reads cleanHistory/acoResult (settled before Promise.all); writes
  // compressed history via return value — buildMessages reads it AFTER the
  // await (relocated below recallDone). Gate + try/catch semantics unchanged.
  if (agent._scm?.graduatedSummarizer && !freshSession && cleanHistory.length > 30 && !acoResult.needsReset) {
    try {
      _compressed = await _processAndArchive(agent, { cleanHistory, acoResult, topicContext, _stageT });
    } catch (gsErr) {
      logger.debug("[GraduatedSummarizer] Non-fatal: " + gsErr.message);
      // Falls back to cleanHistory — no impact on functionality
    }
  }

  // [CTX-V3 W3-1] S1 (soft) safety net — at ≥90% utilization, when the GS
  // pipeline above did NOT run (short history / no summarizer), still shed
  // Zone-3 (summary/topic) messages only. Never folds: S2 (95%) owns the fold.
  if (_compressed === null && !freshSession && acoResult && acoResult.safetyNetTier === "s1") {
    try {
      const aco = require("./aco");
      const maxChars = acoResult.maxHistoryChars || acoResult.budgetChars || Infinity;
      const r = aco.trimZone3Only(cleanHistory, maxChars);
      if (r && r.removedCount > 0) {
        logger.debug(
          "[CTX-V3 W3-1] S1 safety net: shed " +
            r.removedCount +
            " Zone-3 message(s)" +
            (r.zone3Exhausted ? " — Zone 3 exhausted, S2 (95%) owns the rest" : ""),
        );
        _compressed = r.trimmed;
      }
    } catch (s1Err) {
      logger.debug("[CTX-V3 W3-1] S1 safety net skipped: " + s1Err.message);
    }
  }
  return _compressed;
}

module.exports = { runGsCompression };
