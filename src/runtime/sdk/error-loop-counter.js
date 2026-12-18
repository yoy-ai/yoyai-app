"use strict";
/**
 * [AME C346] Error-loop counter — extracted VERBATIM from agent.js `onStepFinish`
 * (the "B5-FIX: update error loop counter" block).
 *
 * ZERO BEHAVIOUR CHANGE: the decision logic below is byte-identical to the block
 * it replaced (indentation dedented one level only); no identifier was renamed.
 *
 * B5-FIX semantics:
 *   A step "all errors" = had tool calls AND every tool result indicates failure.
 *   Environmental failures (timeouts, guard blocks, network hiccups) are NOT the
 *   model spiralling — they must not count toward the error-loop abort.
 *
 * State ownership: `_consecutiveErrorSteps` / `_lastErrorSignature` stay owned by
 * agent.js (closure vars read at the abort checks). This module receives the
 * current values and returns the next ones, so agent.js remains the single owner.
 */

function countErrorStep({
  step,
  toolResults,
  hadToolCalls,
  ERROR_LOOP_THRESHOLD,
  isEnvironmentalError,
  errorSignature,
  _consecutiveErrorSteps,
  _lastErrorSignature,
}) {
  if (hadToolCalls && toolResults.length > 0) {
    const allFailed = toolResults.every((r) => {
      const res = r.result || {};
      if (res.success === false) return true;
      const errStr = String(res.error || res.content || "");
      return (
        errStr.includes("ENOENT") ||
        errStr.includes("Unknown tool") ||
        errStr.includes("not found") ||
        errStr.includes("blocked") ||
        errStr.includes("SOURCE PROTECTION") ||
        errStr.includes("PROTECTED ZONE") ||
        errStr.includes("Command failed") ||
        errStr.includes("timed out")
      );
    });
    // Environmental failures (timeouts, guard blocks, network hiccups)
    // are NOT the model spiralling — they must not count toward the
    // error-loop abort. Without this, a handful of slow/timed-out shell
    // commands mid-task kills an otherwise-healthy run (a major cause of
    // "agent stopped in the middle of work").
    // 2026-09-25 ROOT-CAUSE FIX: delegate to the shared environmental
    // error classifier. The old inline list covered only 7 signatures,
    // so ENOSPC / EPIPE / permission / ECONNREFUSED / DNS / SSH /
    // Windows-shell failures were counted as model errors — a handful
    // mid-task tripped ERROR_LOOP_THRESHOLD and aborted a healthy run
    // (the "agent stopped mid-task / stopped responding" bug).
    const _envOnly = allFailed && toolResults.every((r) => isEnvironmentalError(r.result || {}));
    if (allFailed && !_envOnly) {
      // Signature = tool names + normalized error text. Strip paths + digits
      // so cosmetically-different failures of the same kind collapse together.
      const _sig = errorSignature(toolResults, step.toolCalls);
      if (_sig === _lastErrorSignature) {
        _consecutiveErrorSteps++; // same failure again -> genuinely stuck
      } else {
        _consecutiveErrorSteps = 1; // new failure -> model is exploring
      }
      _lastErrorSignature = _sig;
      console.warn(
        `[SDK:Agent] Error step ${_consecutiveErrorSteps}/${ERROR_LOOP_THRESHOLD} — all tools errored this step`,
      );
    } else {
      if (_envOnly) {
        console.warn(
          "[SDK:Agent] All tools failed but environmental (timeout/guard) — not counting toward error loop.",
        );
      }
      _consecutiveErrorSteps = 0; // reset on any successful tool result
      _lastErrorSignature = ""; // clear signature on recovery
    }
  } else if (!hadToolCalls) {
    _consecutiveErrorSteps = 0; // model responded with text — reset
    _lastErrorSignature = ""; // clear signature on text response
  }
  return { _consecutiveErrorSteps, _lastErrorSignature };
}

module.exports = { countErrorStep };
