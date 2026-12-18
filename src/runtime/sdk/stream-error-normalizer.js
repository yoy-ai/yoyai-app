"use strict";
// [AME C334] Extracted VERBATIM from agent.js `case "error"` block (L1817-1872).
// Zero behaviour change: identifiers, regexes and comments are byte-identical to
// the original. The block mutated four outer closure vars; those are returned as
// plain state instead, and agent.js assigns them straight back at the call site.
// NOTE: the two retryable regexes below are intentionally NOT deduplicated — they
// differ (the inner one adds context.length|max.token|too.long|token.limit) and
// merging them would be a behaviour change, which this cycle forbids.

// [LaneB b21 2026-11-09] Bible §5: this catch used to silently write
// "unknown stream error", leaving the retryable classifier blind (quota/
// billing codes invisible). Count + warn-once; fail-open text unchanged.
let _unserializableStreamErrorCount = 0;
let _warnedUnserializableStreamError = false;

function normalizeStreamError({
  chunk,
  fullText,
  fullTextIsError,
  maskSecrets,
  friendlyError: _friendlyError,
  logger,
}) {
  let _streamErrRetryable = false;
  let _streamError = "";
  let _fullTextIsError = fullTextIsError;

  // FIX 2026-09-14 (Brian): normalise nested SSE error envelopes.
  // OpenAI/compat SSE errors arrive as {type:"error", error:{message, code}}.
  // Reading only chunk.error.message produced the literal "[object Object]",
  // which broke the user-facing message AND the retryable classifier — so
  // quota/billing failures never cascaded and the turn died mid-task.
  const _errObj = chunk.error ?? chunk;
  const _errCode = _errObj?.error?.code || _errObj?.code || _errObj?.error?.type || _errObj?.type || "";
  let _errText = "";
  if (typeof _errObj === "string") _errText = _errObj;
  else _errText = _errObj?.message || _errObj?.error?.message || "";
  if (!_errText || _errText === "[object Object]") {
    try {
      _errText = JSON.stringify(_errObj).slice(0, 400);
    } catch {
      _unserializableStreamErrorCount += 1;
      if (!_warnedUnserializableStreamError) {
        _warnedUnserializableStreamError = true;
        console.error(
          "[SDK:StreamError] error envelope unserializable - retryable classifier falls back to literal 'unknown stream error' (quota/billing codes invisible) [LaneB b21]",
        );
      }
      // expected: non-serializable error payload (circular ref / BigInt) — fall
      // back to a generic label (non-fatal, safe to ignore) rather than letting
      // the error-path itself throw. Still never surfaces "[object Object]".
      _errText = "unknown stream error";
    }
  }
  if (!_errText || _errText === "[object Object]") _errText = "unknown stream error";
  const errMsg = _errCode && !_errText.includes(_errCode) ? `${_errCode}: ${_errText}` : _errText;

  // [CONTENT-POLICY FIX 2026-11-08] A moderation / content-policy rejection is
  // NOT a key problem: the SAME prompt is rejected by every key in the cascade.
  // Cascading on it burns N keys and then reports a generic "all keys failed"
  // instead of telling the user the real reason. Detect it FIRST and surface it.
  const _isContentPolicy =
    /content\.exists(\.risk)?|content_moderation|content.policy|policy.violation|moderation|safety\.system|flagged|harmful|prohibited/i.test(
      errMsg,
    );
  // [FLAG-SPLIT 2026-11-08] The OUTER flag excludes the network-transport class
  // (econn*/etimedout/enotfound/socket.hang.up/epipe/...): a transport blip is
  // not key evidence, so this flag must stay false to avoid cooling a healthy
  // key. Cascading for transport errors is owned by (a) the INNER empty-fullText
  // classifier below and (b) s1-stream-delivery own regex — both keep the full
  // transport class. See c764 test: "network-class errors stay flag-false but
  // still cascade (intentional split)".
  _streamErrRetryable =
    !_isContentPolicy &&
    /rate.limit|429|quota|insufficient|overloaded|503|502|service.unavailable|plan.limit|concurrent|prompt.quota|used.up|usage.limit|usage_limit|weekly.limit|7.day|exhaust|balance|credit|billing|payment|daily.limit|monthly.limit|free.tier|free.limit|recharge|1301|4130|401|token.expired|unauthorized|incorrect|authentication|unknown.model|invalid.model|model.not.found|model.not.supported|unsupported.model|no.such.model|model.code|content.exists.risk|content.exists|content_moderation|overload_error|capacity|temporarily.unavail|upstream.error/i.test(
      errMsg,
    );
  console.error(`[SDK:Agent] Stream error:`, maskSecrets(errMsg));
  // [2026-11-22 12:40 row 81] An unexpected TypeError in the stream path used to log ONE line with no location, so the
  // turn died silently and the only clue was "Cannot read properties of undefined (reading 'type')" — twice in a row
  // after two restarts, with no way to tell which of a dozen `.type` reads threw. Log the first frames for
  // programmer errors (TypeError/ReferenceError) only: provider failures are messages, not bugs, and their stacks are
  // noise.
  try {
    const _stack = _errObj && typeof _errObj.stack === "string" ? _errObj.stack : "";
    const _name = _errObj && _errObj.name ? String(_errObj.name) : "";
    const _frames = _stack ? _stack.split("\n").slice(0, 5).join(" | ") : "";
    if (_frames && /^(TypeError|ReferenceError)/.test(_name)) {
      console.error(`[SDK:Agent] Stream error site:`, maskSecrets(_frames));
    }
  } catch (e) {
    // logging must never mask the original failure — but a failed trail must not
    // vanish either (census: comment-only catch was an EMPTY ratchet site)
    console.warn("[SDK:Agent] stream-error stack log failed:", e && e.message);
  }
  // S1 FIX v2: Always capture _streamError so post-stream cascade logic fires.
  // Previously, when fullText was empty, the error was written directly to fullText
  // (256 chars), which made S3 think "meaningful work" was done → cascade blocked.
  _streamError = maskSecrets(errMsg);
  if (!fullText) {
    // Don't write friendly error to fullText yet — S1 post-stream logic will
    // decide whether to cascade (retryable) or surface error (non-retryable).
    // Only set if this is clearly non-retryable to avoid blank response.
    const _isRetryable =
      !_isContentPolicy &&
      /rate.limit|429|quota|insufficient|overloaded|503|502|service.unavailable|plan.limit|concurrent|prompt.quota|context.length|max.token|too.long|token.limit|used.up|usage.limit|usage_limit|weekly.limit|7.day|exhaust|balance|credit|billing|payment|daily.limit|monthly.limit|free.tier|free.limit|recharge|1301|4130|401|token.expired|unauthorized|incorrect|authentication|unknown.model|invalid.model|model.not.found|model.not.supported|unsupported.model|no.such.model|model.code|content.exists.risk|content.exists|content_moderation|econnreset|econnrefused|econnaborted|etimedout|eai_again|enotfound|enetunreach|ehostunreach|network.error|connection.reset|socket.hang.up|premature.close|fetch.failed|und_err|stream.idle|idle.timeout|epipe|broken.pipe|overload|capacity|temporarily.unavail|upstream.error/i.test(
        errMsg,
      );
    if (!_isRetryable) {
      fullText = _friendlyError(errMsg);
      _fullTextIsError = true;
    } else {
      // [CASCADE FIX] Retryable error with no text yet — leave fullText
      // EMPTY so s1-stream-delivery sees "no meaningful work" and throws
      // the cascade signal. Writing _friendlyError() here (the old
      // behaviour) put a 255-char error string into fullText; that made
      // S1/S3 think real work existed and DELIVERED the error instead of
      // failing over to the next key (David: "Hi" -> quota message).
      _fullTextIsError = true;
      fullText = "";
    }
  } else {
    // S1 FIX: Stream killed mid-response after partial text was generated.
    // Save the error message so the post-stream logic can decide whether
    // to cascade failover or surface it to the user.
    _streamError = maskSecrets(errMsg);
    logger.debug(
      `[SDK:Agent] Stream killed with ${fullText.length} chars of partial text — error captured for post-stream recovery`,
    );
  }
  return {
    streamErrRetryable: _streamErrRetryable,
    streamError: _streamError,
    fullText,
    fullTextIsError: _fullTextIsError,
  };
}

module.exports = {
  normalizeStreamError,
  // [LaneB b21] test seam - read-only counters (single-flight module)
  __laneBStreamErrorStats: () => ({
    unserializableStreamErrorCount: _unserializableStreamErrorCount,
    warnedUnserializableStreamError: _warnedUnserializableStreamError,
  }),
};
