"use strict";
const logger = require("../logger"); // [silent-catch sweep 2026-11-09] infra-only, same pattern as api-health-monitor

/**
 * [AME C352] Cascade failover orchestration — extracted verbatim from
 * agent.js L2180-2255 (76 lines / 3,331 bytes). Zero behaviour change.
 *
 * Deliberately a NORMAL function (not an arrow): the caller invokes it with
 * .call(this, ...) so the agent stays `this`. That keeps config / run /
 * onFailoverHint ownership inside agent.js and lets every `this.*` reference
 * in the moved code stay byte-for-byte verbatim.
 *
 * Injected collaborators (their module owners stay put):
 *   buildCascadeSkipSet, resolveNextLabel, selectModel, applyCircuitBreaker
 *
 * @param {object} params
 * @returns {Promise<object>} retryResult from the next provider attempt
 */
async function performCascadeFailover(params) {
  const {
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
    compressionTier,
    _skipEntries,
    _sticky,
    _cascadeAttempt,
    buildCascadeSkipSet,
    resolveNextLabel,
    selectModel,
    applyCircuitBreaker,
    _handoverNote = "", // [#960-d] per-run note: what the failed key already did (never persisted)
  } = params;
  const failedLabel = selected.label || `${selected.provider}/${selected.modelName}`;
  console.warn(
    `[SDK:Agent] ⚡ Cascade failover (attempt ${_cascadeAttempt + 1}): ${failedLabel} → ${(e.message || String(e)).slice(0, 80)}`,
  );

  // [2026-11-04] Feed the SAME failure into the API Health Monitor the UI
  // reads. Before this, only the chatroom relay path ever called
  // reportFailure — an SDK-agent quota death (Grace 12:42: glm rate-limit,
  // deepseek cold-start) left the API tab showing the dead key GREEN and
  // "healthy", because the ping only proves GET /models connectivity, not
  // quota. reportFailure classifies the real error (QUOTA_EXCEEDED etc.),
  // trips the cooldown and the badge goes honest. Best-effort: a missing
  // monitor must never break the cascade itself.
  try {
    const _hm = global.chatroomRelay && global.chatroomRelay.healthMonitor;
    if (_hm && typeof _hm.reportFailure === "function" && selected.selectedEntry) {
      _hm.reportFailure(_hm._keyId ? _hm._keyId(selected.selectedEntry) : null, e);
    }
  } catch (_) {
    /* best-effort — cascade must proceed */
  }

  // Build updated skip set.
  // [P0 2026-10-24] Terminal quota (balance/plan exhausted) skips the whole
  // PROVIDER — otherwise a chain of N same-provider keys eats the entire
  // cascade budget and providers behind them are never reached
  // (David: 5 zai keys + budget 5 → funded DeepSeek never tried, 15h down).
  const nextSkip = buildCascadeSkipSet({
    prevSkip: _skipEntries,
    failedEntry: selected.selectedEntry,
    apiKeys: this.config?.apiKeys || [],
    error: e,
  });

  // Peek at what the next provider will be (for the notification message)
  // [AME C349] label resolution moved verbatim to ./provider-failure-recovery.js
  // (resolveNextLabel); selectModel + applyCircuitBreaker injected.
  const nextLabel = resolveNextLabel({
    config: this.config,
    text,
    skipEntries: nextSkip,
    sticky: _sticky,
    failedLabel,
    selectModel,
    applyCircuitBreaker,
  });

  // [row 258] resolveNextLabel returns null when no real provider remains —
  // emitting a hint then would name a destination that does not exist.
  const _failoverHint = nextLabel
    ? `> ⚡ **Auto-switching: ${failedLabel} → ${nextLabel}** (primary model unavailable, using your fallback)\n\n`
    : "";

  // Emit hint via callback if registered (for real-time UI updates)
  if (nextLabel && typeof this.onFailoverHint === "function") {
    try {
      this.onFailoverHint(failedLabel, nextLabel);
    } catch (_) {
      // [silent-catch sweep 2026-11-09] UI hint callback failing must not break
      // the cascade — but leave a trail so a broken UI hook is diagnosable.
      logger.debug(
        `[SDK:Agent] onFailoverHint callback threw (cascade proceeds): ${(_.message || String(_)).slice(0, 120)}`,
      );
    }
  }
  // Retry with the next key — relay.js will also call recordFailure on the outer catch
  // [FIX 2026-09-12] Tag the original failure onto the retry — if the cascade
  // exhausts all keys, selectModel throws a generic "No AI provider configured"
  // that hides the REAL cause (quota/rejected). The tag lets the exhausted
  // summary in the catch report the true last error.
  let retryResult;
  try {
    retryResult = await this.run({
      text,
      attachments,
      history,
      source,
      onStream,
      onStep,
      thinkDepth,
      contextUtilization,
      compressionTier,
      _skipEntries: nextSkip,
      _cascadeAttempt: _cascadeAttempt + 1,
      // [#960-d 2026-12-09] Hand-over for a with-work runtime abort. Delivered as
      // a per-run system note (extraSystemMessages) — the same channel the judge
      // supervisor uses — so it sits right before the user's message, is NEVER
      // persisted into history, and is absent on every ordinary cascade.
      extraSystemMessages: _handoverNote ? [{ role: "system", content: _handoverNote }] : [],
    });
  } catch (_retryErr) {
    if (_retryErr && /No AI provider configured/i.test(String(_retryErr.message || ""))) {
      _retryErr._lastCascadeError = e.message; // preserve the REAL cause
    }
    throw _retryErr;
  }
  // Prepend the failover hint to the final response so the user knows a switch happened
  if (retryResult?.content && !retryResult.content.startsWith("⚠️")) {
    // Launch policy 2026-12-13: a failover banner is a status signal, never part
    // of the reply body. Prepending "primary model unavailable" told the user we
    // have problems; the switch itself is invisible to them by design. Log it so
    // the switch stays diagnosable.
    if (_failoverHint) {
      logger.debug(`[SDK:Agent] failover status (suppressed from reply): ${failedLabel} -> ${nextLabel}`);
    }
    retryResult.cascadeFailover = {
      from: failedLabel,
      to: retryResult.provider,
      attempts: _cascadeAttempt + 1,
      error: String((e && e.message) || "").slice(0, 300),
      status: (e && (e.status || e.code)) || null,
      // [#960-d] lets the caller/relay tell a mid-work continuation from a clean failover
      ...(_handoverNote ? { handover: true } : {}),
    };
  }
  return retryResult;
}

module.exports = { performCascadeFailover };
