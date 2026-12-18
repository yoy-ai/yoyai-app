'use strict';
// [AME u264 seam-11] Catch-cascade island extracted VERBATIM from
// agent-run-inner.js catch clause (#960 runtime-abort cascade + user-abort
// classification + FIX #4 retry classify + #960-b no-work retry cascade).
// Early exits return a response directly (mapped to out.response); fall-
// through returns the flags the remaining catch tail consumes. Zone body
// is byte-verbatim; performCascadeFailover stays owned by ./cascade-
// failover.js and .call(this) keeps the host receiver identical.
//
// [#960-d 2026-12-09] ONE DELIBERATE DELTA on the zone (everything else stays
// verbatim): a runtime abort that already did meaningful work now cascades too,
// WITH a hand-over note. Before this the with-work case fell through to the S3
// partial delivery ("reply continue") — the "stops halfway through work"
// symptom. It was correct not to cascade blindly: the retry only receives
// history + the user's text, and the tool-call memo is per-run, so a naive
// retry could re-run a commit / a send / a write. The note built by
// ./runtime-abort-handover.js closes exactly that gap.

const { performCascadeFailover } = require('./cascade-failover');

function zone(ctx) {
  const {
    e,
    toolsUsed,
    fullText,
    selected,
    _cascadeAttempt,
    MAX_CASCADE_ATTEMPTS,
    logger,
    _watchdog,
    provider,
    modelName,
    thinkText,
    _taskTimeoutHandle,
    _taskAbort,
    text,
    attachments,
    history,
    source,
    onStream,
    onStep,
    thinkDepth,
    contextUtilization,
    _skipEntries,
    _sticky,
    buildCascadeSkipSet,
    resolveNextLabel,
    selectModel,
    applyCircuitBreaker,
    fullTextIsError: _fullTextIsError,
    actionLedger,
    toolResultDigest,
  } = ctx;

    const _abortReasonText = String((_taskAbort && _taskAbort.signal && _taskAbort.signal.reason) || "");
    const _isRuntimeAbort = _abortReasonText === "stream_idle_timeout" || _abortReasonText === "no_progress_watchdog";
    const _runtimeAbortNoWork =
      _isRuntimeAbort && !(toolsUsed.length > 0 || (fullText && fullText.length > 200 && !_fullTextIsError));
    if (_runtimeAbortNoWork && selected?.selectedEntry && _cascadeAttempt < MAX_CASCADE_ATTEMPTS) {
      logger.warn(
        `[SDK:Agent] [#960] Runtime abort (${_abortReasonText}) with no work — cascading to next entry (attempt ${
          _cascadeAttempt + 1
        }/${MAX_CASCADE_ATTEMPTS}) instead of delivering nothing`,
      );
      return performCascadeFailover.call(this, {
        e,
        selected,
        text,
        attachments,
        history,
        source,
        onStream,
        onStep,
        thinkDepth,
        contextUtilization,
        _skipEntries,
        _sticky,
        _cascadeAttempt,
        buildCascadeSkipSet,
        resolveNextLabel,
        selectModel,
        applyCircuitBreaker,
      });
    }
    // ── Detect user-initiated aborts (Smart Merge, Stop button) ──────────────
    // [AME C376] Abort classification + both smart-merge delivery responses
    // extracted VERBATIM to ./user-abort-delivery.js (zone sha1 33c52258b4e1,
    // zero behaviour change). Fall-through flags feed the FIX #4 (retry-exhausted)
    // and S3 partial-delivery guards below with their exact original values.
    const _ab = require("./user-abort-delivery").classifyUserAbort({
      e,
      toolsUsed,
      fullText,
      fullTextIsError: _fullTextIsError,
      stalledByWatchdog: !!(_watchdog && _watchdog.isStalled()),
      provider,
      modelName,
      thinkText,
      taskTimeoutHandle: _taskTimeoutHandle,
      logger,
    });
    if (_ab.response) return _ab.response;
    const _isAbortError = _ab.isAbortError;
    const _s3_hasWork = _ab.s3HasWork;
    // ── FIX #4: RetryError → graceful network message, NOT "Connection interrupted" ──
    // The SDK (maxRetries:3) throws RetryError after retrying network drops
    // (ECONNRESET/EPIPE/fetch failed). Its name is NOT AbortError, so it currently
    // falls through into the "Connection interrupted" branch — scaring the user
    // even though it's just a transient network exhaustion. Classify it as a
    // graceful, actionable message instead.
    // [AME C338] Classifier + response builder extracted verbatim to ./retry-exhausted-recovery.js
    const { isRetryExhausted, buildGracefulNetworkResponse } = require("./retry-exhausted-recovery");
    const _isRetryExhausted = isRetryExhausted(e);
    // ── [#960-b 2026-10-31] RetryError with NO work cascades BEFORE partial ──
    // Fleet evidence (Hugo 49×/David 134× AI_RetryError in one day): a z.ai
    // 429/1113 storm exhausts the SDK's 4 attempts, and AI_RetryError's name
    // never matches isRetryableProviderError — so the turn fell straight to
    // the graceful partial with ZERO cascade attempts. Users saw dead turns
    // whenever the FIRST key was rate-limited, even with healthy siblings.
    // With meaningful work we still deliver partial (S3: completed tool work
    // is never thrown away); with nothing done we regenerate on the next
    // key/entry so the answer still completes.
    if (
      _isRetryExhausted &&
      !_s3_hasWork &&
      !_isAbortError &&
      selected?.selectedEntry &&
      _cascadeAttempt < MAX_CASCADE_ATTEMPTS
    ) {
      logger.warn(
        `[SDK:Agent] [#960-b] Retry exhausted with no work — cascading to next entry (attempt ${
          _cascadeAttempt + 1
        }/${MAX_CASCADE_ATTEMPTS}) instead of delivering nothing`,
      );
      return performCascadeFailover.call(this, {
        e,
        selected,
        text,
        attachments,
        history,
        source,
        onStream,
        onStep,
        thinkDepth,
        contextUtilization,
        _skipEntries,
        _sticky,
        _cascadeAttempt,
        buildCascadeSkipSet,
        resolveNextLabel,
        selectModel,
        applyCircuitBreaker,
      });
    }
  // ── [#960-d 2026-12-09] Runtime abort WITH work → cascade with a hand-over ──
  // A timer can fire after tools already ran. That used to END the turn with
  // "reply continue". Now the next key continues, and receives a note listing
  // the completed tool work so it does not repeat it (see module header).
  //   • `no_progress_watchdog` with a TOOL IN FLIGHT is excluded: the busy tier
  //     is 30 min, a stall that long means the tool itself is dead — a retry
  //     cannot finish it and must not re-run it. S3 partial delivery applies.
  //   • Guarded by the same attempt ceiling as the no-work path, and only fires when a
  //     hand-over note could be built — otherwise S3 partial delivery applies as before.
  //   • `selected` carries the label the note names as the failed key.
  if (
    _isRuntimeAbort &&
    !_runtimeAbortNoWork &&
    _abortReasonText !== "no_progress_watchdog_busy" &&
    selected?.selectedEntry &&
    _cascadeAttempt < MAX_CASCADE_ATTEMPTS
  ) {
    const { buildRuntimeAbortHandover } = require("./runtime-abort-handover");
    const _handoverNote = buildRuntimeAbortHandover({
      // Optional inputs: an older caller / test passes neither. Undefined is safe —
      // a missing ledger yields "" and the safety net below keeps the S3 delivery.
      deliveryCheck:
        actionLedger && typeof actionLedger.getDeliveryCheck === "function" ? actionLedger.getDeliveryCheck() : null,
      toolResultDigest: Array.isArray(toolResultDigest) ? toolResultDigest : [],
      partialText: _fullTextIsError ? "" : fullText,
      failedLabel: selected.label || `${selected.provider || "?"}/${selected.modelName || "?"}`,
      reason: _abortReasonText,
    });
    // Safety net: without a note the next key would be blind to the work already
    // done (older callers that pass no ledger) — then ending with the completed
    // work is safer than a retry that may repeat it.
    if (!_handoverNote) {
      logger.warn(
        `[SDK:Agent] [#960-d] Runtime abort (${_abortReasonText}) with work but NO hand-over available — not cascading (S3 delivery)`,
      );
    } else {
      logger.warn(
        `[SDK:Agent] [#960-d] Runtime abort (${_abortReasonText}) WITH work — cascading to next entry with hand-over (attempt ${
          _cascadeAttempt + 1
        }/${MAX_CASCADE_ATTEMPTS}; ${toolsUsed.length} tool name(s)) instead of ending the turn`,
      );
      return performCascadeFailover.call(this, {
        e,
        selected,
        text,
        attachments,
        history,
        source,
        onStream,
        onStep,
        thinkDepth,
        contextUtilization,
        _skipEntries,
        _sticky,
        _cascadeAttempt,
        buildCascadeSkipSet,
        resolveNextLabel,
        selectModel,
        applyCircuitBreaker,
        _handoverNote,
      });
    }
  }
  return {
    __fall: true,
    isAbortError: _isAbortError,
    s3HasWork: _s3_hasWork,
    isRetryExhausted: _isRetryExhausted,
    buildGracefulNetworkResponse,
  };
}

async function fire(ctx) {
  const _r = zone.call(this, ctx);
  if (_r && _r.__fall) {
    return {
      response: null,
      isAbortError: _r.isAbortError,
      s3HasWork: _r.s3HasWork,
      isRetryExhausted: _r.isRetryExhausted,
      buildGracefulNetworkResponse: _r.buildGracefulNetworkResponse,
    };
  }
  return { response: await _r };
}

module.exports = { fire };
