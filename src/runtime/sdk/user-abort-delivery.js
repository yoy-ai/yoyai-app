// ── [AME C376] user-abort-delivery.js ─────────────────────────────────────
// Extracted VERBATIM from agent.js _runInner catch block (zone anchored by
// "── Detect user-initiated aborts (Smart Merge, Stop button)" and ending
// before "── FIX #4: RetryError"; zone sha1 33c52258b4e1). Zero behaviour change:
//   • abort WITH work     → deliver partial work silently (stall note if the
//                           no-progress watchdog fired — never silent on a true stall)
//   • abort with NO work  → silent skip marker (_userAborted; relay suppresses)
//   • not an abort        → { isAbortError, s3HasWork } so the caller's FIX #4
//                           (retry-exhausted) and S3 partial-delivery guards keep
//                           their exact original conditions.
"use strict";

function classifyUserAbort(ctx) {
  const {
    e,
    toolsUsed,
    fullText,
    fullTextIsError,
    stalledByWatchdog,
    provider,
    modelName,
    thinkText,
    taskTimeoutHandle,
    logger,
  } = ctx;

  // ── Detect user-initiated aborts (Smart Merge, Stop button) ──────────────
  // These are NOT errors — the user intentionally interrupted to steer or merge.
  // Deliver whatever work was done WITHOUT the scary "Connection interrupted" message.
  // [W1212 2026-12-12] A watchdog stall is OUR timer firing, never a user stop — so it is
  // classified first and on its own. Measured (HugoDay keep-alive.out 2026-12-11, 3 trips
  // 18:50 / 19:06 / 21:13 UTC): the caught error is a bare "no_progress_watchdog" Error
  // (ErrorTaxonomy: "no error details available"), which is NOT AbortError-shaped, so both
  // stall notes below sat behind _isAbortError and never ran on the production path. The
  // user read S3's generic "Connection interrupted" instead, and the old with-work note
  // said "10 minutes" while the idle tier is 240 s.
  const _isWatchdogStall = stalledByWatchdog === true;
  if (_isWatchdogStall) {
    const _wdIdleSeconds = Math.round(require("./progress-watchdog").DEFAULT_IDLE_NO_PROGRESS_MS / 1000);
    const _wdHead = fullText && !fullTextIsError ? fullText : "";
    const _wdToolLine =
      toolsUsed.length > 0 ? `I ran ${toolsUsed.length} tool(s) before that: ${toolsUsed.join(", ")}. ` : "";
    // Same facts for every stall, work or not. No "work saved" claim when there is none.
    const _wdNote =
      (_wdHead ? "\n\n" : "") +
      "🐢 *I stalled — the model sent nothing for " +
      _wdIdleSeconds +
      " seconds. " +
      _wdToolLine +
      (_wdHead
        ? "I've saved what I wrote above. Reply 'continue' and I'll pick up from here."
        : "Nothing was finished, so there is nothing to keep. Reply 'retry' and I'll start again.") +
      "*";
    clearTimeout(taskTimeoutHandle);
    logger.warn(
      `[SDK:Agent] Watchdog stall — reporting it honestly (${toolsUsed.length} tool(s), ${_wdHead.length} chars kept)`,
    );
    return {
      response: {
        content: _wdHead + _wdNote,
        provider,
        model: modelName,
        toolsUsed,
        thinking: thinkText,
        attachments: [],
        _watchdogStalled: true,
      },
    };
  }
  // [2026-12-24 ROOT FIX — Hugo "That reply didn't come back"] `terminated` is
  // undici's generic "stream/socket destroyed" TypeError (provider connection
  // dropped mid-stream) — NOT a user gesture. Treating it as a user abort delivered
  // 2 tools / 0 chars silently → empty reply → "That reply didn't come back…".
  // Only genuine user/runtime aborts (AbortError, smart-merge, user-stop/user-abort)
  // belong here; a terminated stream must flow into the normal retry/cascade path.
  const _isAbortError =
    e.name === "AbortError" || /abort|smart-merge|user-stop|user-abort|signal/i.test(e.message || String(e));
  const _s3_hasWork = toolsUsed.length > 0 || (fullText && fullText.length > 200 && !fullTextIsError);
  if (_isAbortError && _s3_hasWork) {
    // User steered/interrupted — deliver partial work silently (no error suffix)
    let _ft = fullText;
    clearTimeout(taskTimeoutHandle);
    logger.debug(
      `[SDK:Agent] Abort (user-initiated) \u2014 delivering ${toolsUsed.length} tool(s), ${_ft.length} chars silently`,
    );
    return {
      response: {
        content: _ft,
        provider,
        model: modelName,
        toolsUsed,
        thinking: thinkText,
        attachments: [],
      },
    };
  }
  // ── SMART-MERGE FIX: user abort with NO work done — silent skip ──────────
  // When _commitMerge aborts a run that has barely started (no tools, <200
  // chars), the SDK throws a raw string ("smart-merge") whose .message is
  // undefined — the classifier below missed it and it fell through to
  // _friendlyError(undefined) = "⚠️ AI error: unknown error". A user-initiated
  // abort is NEVER an error. Return a skip marker; relay suppresses delivery.
  if (_isAbortError && !_s3_hasWork) {
    // [P3-91 2026-10-29] A WATCHDOG abort is not a user abort, even when there is
    // no work yet — and "no work yet" is the case the watchdog exists FOR: the
    // provider never sent a token, so toolsUsed is empty and fullText is empty.
    // The silent-skip marker below was written for the Stop button, and relay.js
    // suppresses it by design. Falling through to it meant a detected stall was
    // also an invisible one: screen blank, no explanation, nothing to act on.
    // Say it out loud instead. No "work saved" claim — there is no work.
    if (stalledByWatchdog) {
      const _noWorkStallNote =
        "\n\n🐢 *I stalled — the model stopped sending output and I made no progress, so I stopped instead of hanging. Nothing was completed, so there is nothing to recover. This is the bug we are hunting, not something you did. Reply 'retry' and I'll start the task again.*";
      clearTimeout(taskTimeoutHandle);
      logger.warn("[SDK:Agent] Watchdog stall with no work — reporting the stall instead of staying silent");
      return {
        response: {
          content: _noWorkStallNote,
          provider: "stalled",
          model: modelName,
          toolsUsed: [],
          thinking: "",
          attachments: [],
          _watchdogStalled: true,
        },
      };
    }
    logger.debug("[SDK:Agent] User-initiated abort with no work — silent skip marker");
    return {
      response: {
        content: null,
        provider: "aborted",
        model: modelName,
        toolsUsed: [],
        thinking: "",
        attachments: [],
        _userAborted: true,
      },
    };
  }
  // Not an abort — hand the classification flags back for FIX #4 / S3 conditions.
  return { isAbortError: _isAbortError, s3HasWork: _s3_hasWork };
}

module.exports = { classifyUserAbort };
