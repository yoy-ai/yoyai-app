"use strict";
// [AME u264 seam-14] Stream-consume + success-finalize island extracted VERBATIM
// from agent-run-inner.js (163L, zone sha1 b56de1e3c3ab). The island owns:
// consumeStreamWithTimers wiring (idle timer + watchdog + fullStream consume),
// clean-completion flag, S1 post-stream recovery (./s1-stream-delivery), truncation
// hint (./truncation-hint), action-ledger finalize + playbook capture (./playbook-
// capture) + last-turn bookkeeping, token accounting (./token-accounting),
// onStream(null) done-signal, post-response side effects (./run-inner-post-response),
// empty-response fallback (./empty-response-guard) and quality gate
// (./quality-gate-runner). `.call(this)` keeps the host receiver identical
// (._lastActionLedger/._lastTurnTime/._lastToolsUsed writes stay verbatim). The
// caller re-binds the let flags from the return handle and owns _usageData + the
// collected `attachments` (try-scope in the original — returned, never re-declared).

const logger = require("../logger");
const { consumeStreamWithTimers } = require("./stream-timers-consume");
const { collectToolAttachments } = require("./tool-attachments");
const { recordToolResultDigest } = require("./tool-result-digest");
const { recordToolCall } = require("./tool-call-record");
const { appendReasoningDelta, logReasoningEnd, consumeTextDelta } = require("./stream-delta-consume");
const { isToolInputChunk } = require("./tool-input-progress");
const { isToolSettlementChunk, describeToolFailure } = require("./tool-settlement");

async function fire(ctx) {
  let {
    text,
    label,
    source,
    threadId,
    provider,
    modelName,
    selected,
    plan,
    thinkDepth,
    tools,
    model,
    providerOptions,
    finalSystemPrompt,
    effectiveSystemPrompt,
    allMessages,
    onStream,
    streamArgs,
    toolsUsed,
    fullText,
    thinkText,
    _streamError,
    _streamErrRetryable,
    _fullTextIsError,
    _streamCompletedCleanly,
    _taskAbort,
    _idleTimer,
    _watchdog,
    _toolRunning,
    _actionLedger,
    _toolResultDigest,
    _friendlyError,
    maskSecrets,
    _consecutiveErrorSteps,
    ERROR_LOOP_THRESHOLD,
    _taskTimeoutHandle,
    _wasTruncated,
    _lastFinishReason,
    _stageT,
    t0,
    logger,
  } = ctx;
  // [seam-14 throw-path safety] if the island throws mid-stream (S1 cascade throw), the
  // LIVE timers here first, then rethrow: pre-split, the single binding made the host  // catch do exactly this. Normal path is untouched (zone below stays verbatim).
  // [P0 2026-11-04] `attachments` and `_usageData` are BUILT inside this try block but
  // RETURNED from the success handle below, which sits outside it. Block scoping made
  // both unresolvable -> ReferenceError on every successful turn (eslint no-undef).
  // Hoist the bindings; the assignments stay exactly where they were.
  let attachments = [];
  let _usageData = null;
  try {
    const { streamText } = require("ai"); // [seam-14 wiring] bound inside fire() so guard sandboxes can load this module without the full 'ai' dependency graph
    // [seam-14 verbatim zone start]
    // ── STREAM IDLE TIMEOUT — kills dead connections, not long tasks ────────
    // If NO data (chunk, text, tool event) arrives for 300 seconds, the connection
    // is dead and we abort so the cascade can try the next provider.
    // NOTE: this timer is armed BEFORE the first byte, so it also acts as the
    // connection timeout (dead handshake). During tool execution the timer is
    // cleared and re-armed on tool-result — long tools never trip it.
    // Active streaming resets this timer on every chunk. Long tasks that are
    // actively producing output will NEVER hit this timeout.
    attachments = [];
    const _consumeArgs = {
      logger,
      taskAbort: _taskAbort,
      stageT: _stageT,
      streamArgs,
      onStream,
      toolsUsed,
      actionLedger: _actionLedger,
      toolResultDigest: _toolResultDigest,
      attachments,
      maskSecrets,
      friendlyError: _friendlyError,
      streamText,
      appendReasoningDelta,
      logReasoningEnd,
      consumeTextDelta,
      recordToolCall,
      recordToolResultDigest,
      collectToolAttachments,
      describeToolFailure,
      isToolInputChunk,
      isToolSettlementChunk,
      fullText,
      thinkText,
      streamError: _streamError,
      streamErrRetryable: _streamErrRetryable,
      fullTextIsError: _fullTextIsError,
    };
    let _stream = await consumeStreamWithTimers(_consumeArgs);
    // ── EMPTY-ANSWER RECOVERY (root fix 2026-12-21) ─────────────────────────
    // ai@6 exits the step loop when a step has NO tool calls — stopWhen is never
    // consulted (short-circuit), so the recovery ladder cannot run when the model
    // answers a tool result with nothing. Measured 4× on 2026-12-20 (deepseek-flash:
    // completion 224–369 tok, 1–3 steps, stuck-loop 0, step budget never reached).
    // Re-ask ONCE with a nudge instead of dying on the canned STALLED line.
    {
      const _ear = require("./empty-answer-recovery");
      let _earTries = 0;
      while (
        _earTries < _ear.EMPTY_ANSWER_RECOVERY_MAX &&
        _ear.shouldRecoverEmptyAnswer({
          fullText: _stream.fullText,
          toolsUsed,
          streamError: _stream.streamError,
          aborted: !!(_taskAbort && _taskAbort.signal && _taskAbort.signal.aborted),
          consecutiveErrorSteps: _consecutiveErrorSteps,
          errorLoopThreshold: ERROR_LOOP_THRESHOLD,
        })
      ) {
        _earTries++;
        console.warn(
          `[SDK:Agent] empty answer after tool use (no text, no tool call) — re-asking the model (${_earTries}/${_ear.EMPTY_ANSWER_RECOVERY_MAX})`,
        );
        try {
          allMessages.push({ role: "system", content: _ear.recoveryNudge() });
        } catch (_earErr) {
          logger.debug(`[SDK:Agent] empty-answer recovery nudge push failed: ${_earErr && _earErr.message}`);
        }
        _consumeArgs.fullText = _stream.fullText;
        _consumeArgs.thinkText = _stream.thinkText;
        _consumeArgs.streamError = _stream.streamError;
        _consumeArgs.streamErrRetryable = _stream.streamErrRetryable;
        _consumeArgs.fullTextIsError = _stream.fullTextIsError;
        _stream = await consumeStreamWithTimers(_consumeArgs);
      }
    }
    _idleTimer = _stream.idleTimer;
    _watchdog = _stream.watchdog;
    _toolRunning = _stream.toolRunning;
    fullText = _stream.fullText;
    thinkText = _stream.thinkText;
    _streamError = _stream.streamError;
    _streamErrRetryable = _stream.streamErrRetryable;
    // [P0 2026-11-04] `result` (the streamText handle used by token accounting) is
    // created inside consumeStreamWithTimers; the u209/u264 lift left the host passing
    // an identifier that had no binding anywhere -> every turn threw ReferenceError.
    // The consume handle now returns it; bind it here so the pinned island stays verbatim.
    const result = _stream.result;
    _fullTextIsError = _stream.fullTextIsError;

    // UX FIX: the fullStream drained without a thrown exception — mark clean completion.
    // A benign tail error AFTER this point (result.usage, onStream callback, fire-and-forget
    // blocks, quality gate) must NOT surface the scary "Connection interrupted" message.
    if (!_streamError) _streamCompletedCleanly = true;

    // S1 REVISED: Post-stream error recovery — SMARTER cascade logic.
    // PROBLEM: Original S1 threw cascade errors even when tools had already
    // executed successfully or substantial text was generated. This caused Brian
    // to cascade to GPT-4o mid-task, losing all completed tool work.
    //
    // NEW LOGIC: Only cascade when NO meaningful work was done (no tools, no text).
    // If tools ran or text was generated, DELIVER what we have — don't throw it away.
    if (_streamError) {
      // [AME C330] S1 delivery decision extracted to ./s1-stream-delivery.js
      // (verbatim; returns new fullText + optional throwMessage).
      const _s1 = require("./s1-stream-delivery").applyS1StreamDelivery({
        streamError: _streamError,
        toolsUsed,
        fullText,
        fullTextIsError: _fullTextIsError,
        friendlyError: _friendlyError,
        logger,
      });
      fullText = _s1.fullText;
      if (_s1.throwMessage) throw new Error(_s1.throwMessage);
    }
    clearTimeout(_idleTimer); // Clear stream idle timeout — stream completed normally
    if (_watchdog) _watchdog.disarm(); // watchdog no longer needed
    // [AME C345] extracted verbatim to ./truncation-hint.js
    const { buildTruncationHint } = require("./truncation-hint");
    const _hintedText = buildTruncationHint({ fullText, _wasTruncated, _lastFinishReason, _fullTextIsError });
    if (_hintedText !== null) {
      fullText = _hintedText;
      logger.debug("[SDK:Agent] Truncation hint appended to response");
    }
    clearTimeout(_taskTimeoutHandle); // no-op safety (timeout removed)
    _actionLedger.finalize(); // Resolve any pending entries (stream ended)
    this._lastActionLedger = _actionLedger; // Preserve for rehydration briefing
    // ── Procedural Memory (YOY R&D 2026-09-16): capture successful tool ──
    // sequences as reusable playbooks — [AME C324] extracted to ./playbook-capture.js
    // (engine memoized there; silent-by-design; fire-and-forget, no await on purpose).
    require("./playbook-capture").firePlaybookCapture({
      agent: this,
      ledger: _actionLedger,
      userRequest: text,
      model: label,
    });
    this._lastTurnTime = Date.now();
    this._lastToolsUsed = toolsUsed.length > 0 ? [...toolsUsed] : [];
    const ms = Date.now() - t0;
    logger.debug(`[SDK:Agent] Done in ${ms}ms | ${label} | tools: ${toolsUsed.join(",") || "none"}`);

    // [2026-11-04] Mirror the success into the API Health Monitor (same instance
    // the API tab reads). Success is the strongest health evidence — it clears
    // cooldowns/DEAD and now also records real latency, so the badge can finally
    // show "Healthy · NNNms" for keys the ping path never covered (GLM/DeepSeek).
    // Best-effort by design: no monitor → nothing to report, turn unaffected.
    try {
      const _hm = global.chatroomRelay && global.chatroomRelay.healthMonitor;
      if (_hm && typeof _hm.reportSuccess === "function" && selected && selected.selectedEntry) {
        _hm.reportSuccess(_hm._keyId ? _hm._keyId(selected.selectedEntry) : null, ms);
      }
    } catch (_) {
      /* best-effort */
    }
    logger.debug(`[SDK:Agent] 📋 Action Ledger: ${_actionLedger.toLogString()}`);

    // ── Token accounting (Vercel AI SDK v6 correct pattern) ──────────────
    // [AME C326] Extracted VERBATIM to ./token-accounting.js (zone sha1 932d9d80260d,
    // zero behaviour change). Returns _usageData (null = usage not available).
    _usageData = await require("./token-accounting").accountTokens({
      result,
      modelName,
      threadId,
      source,
      provider,
      selected,
      _stageT,
      getBudget: () => this._getTokenBudget(),
      fallbackThreadId: this._threadId,
    });

    if (onStream) onStream(null); // null = done signal

    // ── Post-task memory write (fire and forget) ───────────────────────────
    // [AME u264 f0209 seam-7] post-response side-effect island lifted VERBATIM to
    // ./run-inner-post-response.js (70L: post-task memory write + Phase 2 triggers +
    // SCM post-response + freshness QGate + section enricher). Every dependency is
    // required inline inside the island; `this` (._p2/._p2LastRun/._scm/.dataDir) is
    // preserved via .call(this); plain (non-awaited) call keeps scheduling identical.
    require("./run-inner-post-response").fire.call(this, {
      text,
      toolsUsed,
      plan,
      _toolResultDigest,
      effectiveSystemPrompt,
      _actionLedger,
      fullText,
    });

    // ── Stuck-loop / MAX_STEPS / Error-loop guard — never return empty response after tool use ──
    // [AME C356] Extracted VERBATIM to ./empty-response-guard.js (zero behaviour change):
    // the error-loop / stuck-loop messages and both console.warn calls live in the module.
    // Caller keeps ownership of `fullText` (a `let`) — the module returns the final value.
    // [2026-12-16 Charles] Measured BEFORE the swap: did this run end with tools but no text?
    const _emptyFallbackApplied = !fullText.trim() && toolsUsed.length > 0;
    fullText = require("./empty-response-guard").buildEmptyResponseFallback({
      fullText,
      toolsUsed,
      _consecutiveErrorSteps,
      ERROR_LOOP_THRESHOLD,
    });
    if (_emptyFallbackApplied) {
      // [2026-12-16 Charles — Fay 09:06 / 10:03, "no reply, no error"] The fallback text used to
      // exist ONLY in this return value. Not one text chunk had been streamed, so the renderer
      // opened no bubble; the stream-done that followed still marked the responseId as "shown",
      // and the desktop broadcast of this very text was then deduplicated away
      // (index-inline-onnewchat.js DEDUP LAYER 1). The turn survived only in history.json — it
      // reappeared after a window reload. Paint it live, through the same onStream the model
      // uses, so it takes the normal bubble path (stream-done then carries the same text).
      // It is a failure narration, not a model answer: flag it so the quality gate, the
      // truncation hint and the claim judge all leave it alone (S1-FIX semantics).
      _fullTextIsError = true;
      if (onStream) onStream(fullText);
    }

    // [Removed] OUTPUT_CAP truncation — responses flow at full length

    // [AME C379] Quality Gate Verification System extracted VERBATIM to
    // ./quality-gate-runner.js (zero behaviour change). Caller keeps ownership
    // of `fullText` (a `let`) - module returns final value.
    fullText = await require("./quality-gate-runner").runQualityGate({
      thinkDepth,
      fullText,
      _fullTextIsError,
      _actionLedger,
      provider,
      logger,
      allMessages,
      text,
      finalSystemPrompt,
      tools,
      model,
      providerOptions,
      onStream,
    });
    // [seam-14 verbatim zone end]
  } catch (e) {
    if (_idleTimer) clearTimeout(_idleTimer);
    if (_watchdog) _watchdog.disarm();
    throw e;
  }
  return {
    fullText,
    thinkText,
    attachments,
    streamError: _streamError,
    streamErrRetryable: _streamErrRetryable,
    fullTextIsError: _fullTextIsError,
    streamCompletedCleanly: _streamCompletedCleanly,
    idleTimer: _idleTimer,
    watchdog: _watchdog,
    toolRunning: _toolRunning,
    usageData: _usageData,
  };
}

module.exports = { fire };
