/**
 * S1 stream-error delivery decision — [AME C330] extracted from
 * src/runtime/sdk/agent.js `_runInner` L1906-1940, zero behaviour change.
 *
 * PROBLEM: the original S1 logic threw cascade errors even when tools had
 * already executed successfully or substantial text was generated, cascading
 * to another provider mid-task and losing all completed tool work.
 *
 * NEW LOGIC: cascade ONLY when no meaningful work was done (no tools, no
 * text). If tools ran or text was generated, DELIVER what we have.
 *
 * Stateless w.r.t. agent state: returns { fullText, throwMessage }.
 * Caller assigns fullText back and re-throws when throwMessage is set.
 * Log ordering is preserved exactly (throws log first; the deliver branch
 * appends before logging, so its byte count must be computed post-append).
 */
function applyS1StreamDelivery({ streamError, toolsUsed, fullText: _ftIn, fullTextIsError, friendlyError, logger }) {
  const _streamError = streamError;
  const _fullTextIsError = fullTextIsError;
  const _friendlyError = friendlyError;
  const _out = { fullText: _ftIn, throwMessage: null };

  const _hasToolWork = toolsUsed.length > 0;
  const _hasSubstantialText = _out.fullText && _out.fullText.length > 200 && !_fullTextIsError;
  // A network flap is NOT provider capacity — the LINK failed, not the key or the
  // plan. Treating it as "no work done" (the pre-2026-12-13 behaviour) discarded a
  // short partial answer the user could already see, then failed over and
  // re-generated from scratch. Any partial text a flap interrupted is still text
  // this turn generated, so it follows the same DELIVER rule as longer answers.
  const _networkClass =
    /econnreset|econnrefused|econnaborted|etimedout|eai_again|enotfound|enetunreach|ehostunreach|network.error|connection.reset|socket.hang.up|premature.close|fetch.failed|und_err|stream.idle|idle.timeout|epipe|broken.pipe/i.test(
      _streamError || "",
    );
  const _hasPartialText = !!(_out.fullText && _out.fullText.length > 0 && !_fullTextIsError);
  const _hasMeaningfulWork = _hasToolWork || _hasSubstantialText || (_networkClass && _hasPartialText);

  if (!_hasMeaningfulWork) {
    // No tools ran, no text generated — safe to cascade (nothing to lose)
    const _contextLength = /context.length|max.token|too.long|token.limit/i.test(_streamError);
    if (_contextLength) {
      logger.debug(`[SDK:Agent] S1: Context-length, no work done — cascading`);
      _out.throwMessage = `context_length_exceeded: ${_streamError}`;
      return _out;
    }
    const _retryable =
      /rate.limit|429|quota|insufficient|overloaded|503|502|service.unavailable|plan.limit|concurrent|prompt.quota|used.up|usage.limit|usage_limit|weekly.limit|7.day|exhaust|balance|credit|billing|payment|daily.limit|monthly.limit|free.tier|free.limit|recharge|1301|4130|401|token.expired|unauthorized|incorrect|authentication|unknown.model|invalid.model|model.not.found|model.not.supported|unsupported.model|no.such.model|model.code|content.exists.risk|content.exists|content_moderation|econnreset|econnrefused|econnaborted|etimedout|eai_again|enotfound|enetunreach|network.error|connection.reset|socket.hang.up|premature.close|fetch.failed|und_err|stream.idle|idle.timeout|epipe|broken.pipe/i.test(
        _streamError,
      );
    if (_retryable) {
      logger.debug(`[SDK:Agent] S1: Rate/quota limit, no work done — cascading`);
      // Accuracy matters here: this string reaches the user when failover also
      // fails. A dropped link must not be reported as a plan/quota problem, which
      // sends people to Settings -> API Keys for something that is not a key
      // problem. Raw error stays appended so downstream classification is intact.
      _out.throwMessage = _networkClass
        ? `Network interrupted during streaming: ${_streamError}`
        : `Rate limit during streaming: ${_streamError}`;
      return _out;
    }
    // Non-retryable, no work — surface error
    _out.fullText = _friendlyError(_streamError);
  } else {
    // Tools ran or text was generated — DELIVER, don't cascade
    // CHECK: Is this a user-initiated abort? Don't append error suffix if so.
    // [2026-12-24] `terminated` is a dead upstream stream (undici), not a user abort —
    // it must get the honest "stream interrupted" suffix, not the silent-delivery path.
    const _s1_isAbort = /abort|smart.merge|user.stop|signal/i.test(_streamError || "");
    if (!_s1_isAbort && (_hasSubstantialText || (_networkClass && _hasPartialText))) {
      _out.fullText +=
        "\n\n\u26a0\ufe0f *(The AI stream was interrupted. Partial response shown above\u2014your task may be complete.)*";
    }
    logger.debug(
      `[SDK:Agent] S1: Stream killed but ${_hasToolWork ? toolsUsed.length + " tool(s)" : "no tools"} used, ${_out.fullText.length} chars \u2014 DELIVERING (not cascading)`,
    );
  }
  return _out;
}

module.exports = { applyS1StreamDelivery };
