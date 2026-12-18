'use strict';
// [AME u264 seam-12] Catch tail extracted VERBATIM from agent-run-inner.js:
// seam-11 cascade bridge (run-inner-catch-cascade.fire) + flag re-binds +
// FIX#4 retry-exhausted graceful delivery + S3 partial-delivery + B2
// learnContextCap + retryable cascade + vision rejection + error-surface
// tail (run-inner-exhausted-error). EVERY path returns a response, so fire
// simply awaits the verbatim body; .call(this) keeps the host receiver
// identical for surfaceExhaustedError / performCascadeFailover / the
// seam-11 bridge. fullText write-back (dead for the host) is legalised by
// a let binding outside the verbatim zone.

const { performCascadeFailover } = require('./cascade-failover');
const { surfaceExhaustedError } = require('./run-inner-exhausted-error');
const { learnContextCap, resolveNextLabel } = require('./provider-failure-recovery');
const { buildVisionRejectionResponse } = require('./vision-probe-feedback');
const contextCapRegistry = require('./context-cap-registry');
const visionDetector = require('../../ai/vision-detector');

async function fire(ctx) {
  const {
    e,
    toolsUsed,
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
    selectModel,
    applyCircuitBreaker,
    _fullTextIsError,
    actionLedger, // [#960-d] forwarded to the seam-11 bridge (with-work runtime abort hand-over)
    toolResultDigest,
    _streamError,
    _streamErrRetryable,
    _streamCompletedCleanly,
    _friendlyError,
    isRetryableProviderError,
    __turnResumeRound,
    maxSteps,
    threadId,
    compressionTier,
    contextProfile,
    systemPromptOverride,
    deepThinking,
    topicContext,
  } = ctx;
  let fullText = ctx.fullText;

    const _cc = await require("./run-inner-catch-cascade").fire.call(this, {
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
      // [#960-d 2026-12-09] hand-over inputs for the with-work runtime-abort branch
      actionLedger,
      toolResultDigest,
    });
    if (_cc.response) return _cc.response;
    const _isAbortError = _cc.isAbortError;
    const _s3_hasWork = _cc.s3HasWork;
    const _isRetryExhausted = _cc.isRetryExhausted;
    const buildGracefulNetworkResponse = _cc.buildGracefulNetworkResponse;
    if (_isRetryExhausted && _s3_hasWork && !_isAbortError) {
      clearTimeout(_taskTimeoutHandle);
      logger.warn(
        `[SDK:Agent] Network retry exhausted — delivering partial work gracefully (${toolsUsed.length} tool(s), ${fullText.length} chars)`,
      );
      return buildGracefulNetworkResponse({ toolsUsed, fullText, provider, modelName, thinkText });
    }
    if (_s3_hasWork) {
      // [AME C355] S3 partial-work delivery extracted VERBATIM to ./s3-partial-delivery.js
      // (interrupted suffix + tool-list + provider-error note + response object).
      // Guard stays here; the body returns a fresh fullText we hoist to the caller.
      const { buildS3PartialDelivery } = require("./s3-partial-delivery");
      const _s3rd = buildS3PartialDelivery({
        e,
        fullText,
        toolsUsed,
        thinkText,
        provider,
        modelName,
        _streamError,
        _streamErrRetryable,
        _fullTextIsError,
        _streamCompletedCleanly,
        _friendlyError,
        logger,
        _taskTimeoutHandle,
      });
      fullText = _s3rd.fullText;
      return _s3rd.response;
    }
    // ── B2 fix (2026-09-25): learn the REAL context ceiling on overflow ────
    // [AME C349] decision moved verbatim to ./provider-failure-recovery.js
    // (learnContextCap); registry + logger injected so their owners don't move.
    learnContextCap({
      error: e,
      provider,
      modelName,
      estimatedTokens: this._lastEstimatedTokens || 0,
      registry: contextCapRegistry,
      logger,
    });

    const _isEmptyCompletionSentinel = /empty_completion_cold_start/i.test(e.message || String(e));
    if (
      (isRetryableProviderError(e) || _isEmptyCompletionSentinel) &&
      selected?.selectedEntry &&
      _cascadeAttempt < MAX_CASCADE_ATTEMPTS
    ) {
      // [AME C352] cascade failover orchestration moved verbatim to
      // ./cascade-failover.js (performCascadeFailover). Normal function +
      // .call(this) keeps config / run / onFailoverHint ownership in agent.js.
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

    // Vision runtime probe feedback -- extracted to ./vision-probe-feedback.js [AME C333]
    // If the API rejected because the model can't handle image content,
    // mark it as non-vision in the cache and give a helpful error message.
    const _visionRejection = buildVisionRejectionResponse({
      visionDetector,
      e,
      attachments,
      provider,
      modelName,
      toolsUsed,
      thinkText,
    });
    if (_visionRejection) return _visionRejection;

    // [AME u264 seam-6] Error-surface tail (setup/all-keys gates + turn-resume retry +
    // honest error response) extracted VERBATIM to ./run-inner-exhausted-error.js.
    // .call(this) keeps config/dataDir/_runInner receiver refs identical.
    return await surfaceExhaustedError.call(this, {
      e,
      provider,
      modelName,
      toolsUsed,
      thinkText,
      __turnResumeRound,
      text,
      maxSteps,
      attachments,
      history,
      threadId,
      source,
      onStream,
      onStep,
      thinkDepth,
      contextUtilization,
      compressionTier,
      contextProfile,
      systemPromptOverride,
      deepThinking,
      topicContext,
      _taskAbort,
    });

}

module.exports = { fire };