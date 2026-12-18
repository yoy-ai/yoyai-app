/**
 * relay-pm-zone-steps/cascade.js — COMPLEXITY BATCH 4, commit 2 (queue row 8.0
 * src/chatroom/pm-run-zone). Text-path YAR error ladder carved byte-verbatim
 * from relay-pm-run.js _pmRunZone catch (e) block (L268-339 pre-cut; zone pin
 * r65 G1 covers the family concat — sanctioned re-pin in this PR, c1 precedent).
 *
 * Documented transforms (family doctrine, c1 execute.js precedent):
 *  - dedent 8->2 (catch body depth; c1 precedent dedent 4->2)
 *  - require path re-relativised for the new subdir:
 *    ../runtime/sdk/agent -> ../../runtime/sdk/agent
 *  - prologue: 3-name ctx destructure (_activeRouteKey, _requestTopicId,
 *    _yarT0) — the only ctx entries the ladder reads; stall guard keeps
 *    ctx._yarEverStreamed / ctx._yarStreamSent live-getter reads verbatim.
 *  - epilogue: the smart-merge zone-level early return becomes
 *    { aborted: true } — the wrapper seam re-forwards
 *    { success: true, aborted: true } verbatim (undefined-forward shape);
 *    fall-through returns the runtimeResult rebind.
 * runtimeResult is write-only in the ladder (AST-checked: assigned in both
 * stall-guard branches, never read) — plain local, no seed needed.
 * Everything else byte-verbatim. `this` is the relay (invoked via .call(this)
 * from the _pmRunZone seam).
 */
"use strict";

const logger = require("../../runtime/logger");

async function runErrorLadder(e, ctx) {
  const { _activeRouteKey, _requestTopicId, _yarT0 } = ctx;
  let runtimeResult;
  logger.debug("[YAR] Error:", e.message);
  // SmartRouter: record failure so next message falls over to next priority
  // SMART-MERGE FIX: this run was killed by _commitMerge (or a user stop)
  // — the error is EXPECTED. Suppress delivery AND don't poison the
  // smart-router health with a deliberate abort.
  if (
    this._missionKilled ||
    (this._missionKilledByTopic && this._missionKilledByTopic.has(_requestTopicId)) ||
    /smart.?merge/i.test(e.message || String(e))
  ) {
    logger.debug("[YAR] Expected abort error (smart-merge/stop) — suppressing error delivery");
    return { aborted: true };
  }
  if (_activeRouteKey && this.smartRouter) this.smartRouter.recordFailure(_activeRouteKey);
  if (_activeRouteKey && this.healthMonitor) this.healthMonitor.reportFailure(_activeRouteKey, e);
  let _fe;
  try {
    _fe = require("../../runtime/sdk/agent").friendlyError;
  } catch (_feErr) {
    logger.debug(`[relay-pm] friendlyError require failed: ${_feErr?.message || _feErr}`);
  }

  // Specific graceful messages for common failure modes
  let _yarErrMsg;
  if (/YAR timeout/i.test(e.message)) {
    _yarErrMsg =
      "⏱ The AI took too long to respond. Please try again — if this keeps happening, try /stop then a different model in Settings → API.";
  } else if (e.name === "AbortError" || /terminated|abort/i.test(e.message || "")) {
    // FIX: Catch both named AbortError AND message-based "terminated"/"abort" errors.
    // Some providers return AbortError as a generic error with message "terminated" instead of e.name === "AbortError".
    const _elapsed = Date.now() - (_yarT0 || Date.now());
    const _minElapsed = Math.round(_elapsed / 60000);
    if (_minElapsed >= 8) {
      _yarErrMsg = `⏱ The AI task ran for ${_minElapsed} minutes before the connection was interrupted. This is likely a timeout — try sending your message again or break it into smaller parts.`;
    } else {
      _yarErrMsg =
        "⏱ The AI connection was interrupted. This is usually temporary — please try sending your message again.";
    }
  } else {
    _yarErrMsg = _fe ? _fe(e.message) : `⚠️ AI error: ${(e.message || String(e)).split("\n")[0]}`;
    // [W-P58 win cfa730fc1 port 2026-11-30] stack to the log — TypeError
    // classes were unlocatable with message-only logging. Top 6 frames,
    // guarded: logging must never mask error delivery.
    try {
      logger.error("[relay-pm] AI turn failed:", e && e.stack ? e.stack.split("\n").slice(0, 6).join(" <- ") : e);
    } catch (_logErr) {
      // [W1116] bounded statement, not an empty catch: if the stack logger
      // itself throws, say so cheaply — never rethrow (delivery must survive).
      console.warn(
        "[relay-pm] stack log failed: " + String(_logErr && _logErr.message ? _logErr.message : _logErr).slice(0, 80),
      );
    }
  }

  // v1.5.214: False-positive guard — if content was already streamed to user,
  // don't deliver a separate error message (confuses users who already got a valid response)
  // [FIX 2026-09-15] `_yarDidStream`, `fullText` and `yarResult` are ALL out of
  // scope here (`yarResult` is a const inside the try). Every time the stream
  // died this branch threw ReferenceError instead of delivering the partial-
  // content notice — i.e. it CAUSED the silent mid-task stall it was written to
  // prevent. Now uses the real in-scope trackers: `_yarEverStreamed` (set by the
  // shared stream handler) and `_yarStreamSent` (text actually forwarded).
  if (ctx._yarEverStreamed && ctx._yarStreamSent && ctx._yarStreamSent.trim().length > 50) {
    console.log("[YAR] Error caught but content was already streamed — suppressing error delivery");
    const _allKeysDead = /all keys|exhausted|quota|429/i.test(String((e && e.message) || ""));
    const _stallNote = _allKeysDead
      ? '\n\n---\n⚠️ **All API keys exhausted** — the response above is partial. Send "continue" once a key recovers (quota resets at midnight).'
      : '\n\n---\n⚠️ *(Connection dropped — the response above is partial. Your task context is preserved; send "continue" to resume.)*';
    runtimeResult = {
      response: ctx._yarStreamSent.trim() + _stallNote,
      provider: "partial",
      model: "unknown",
      toolsUsed: [],
      requiresApproval: false,
    };
  } else {
    runtimeResult = {
      response: _yarErrMsg,
      provider: "error",
      model: "none",
      toolsUsed: [],
      requiresApproval: false,
    };
  }
  return { runtimeResult };
}

module.exports = { runErrorLadder };
