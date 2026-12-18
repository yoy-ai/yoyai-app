"use strict";
// [AME C355] S3 partial-work delivery — extracted VERBATIM from agent.js L2094-2131.
// Single responsibility: when the SDK threw but meaningful work already exists,
// build the honest user-facing suffix (interrupted note / tool list / provider-
// error note) and the response object. Zero `this` deps: every outer value is
// injected under its ORIGINAL name, so the moved body is byte-for-byte verbatim
// (no identifier was renamed). The `_s3_hasWork` guard stays in agent.js.
//
// Returns { fullText, response } — fullText is returned because the body mutates
// it before embedding it into response.content.
function buildS3PartialDelivery({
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
}) {
  // Genuine error during streaming — deliver partial with warning.
  // UX FIX: only show the interruption message if the stream actually did NOT complete.
  // If the stream drained cleanly and a benign tail error (usage/callback/quality-gate)
  // landed here, deliver the completed response silently — no scary suffix.
  if (fullText && fullText.length > 0 && !_streamCompletedCleanly) {
    fullText += "\n\n\u26a0\ufe0f *(Connection interrupted. Partial response shown above\u2014ask me to continue.)*";
  } else if (toolsUsed.length > 0 && !_streamCompletedCleanly) {
    fullText =
      _friendlyError(e.message) +
      "\n\n\u26a0\ufe0f *Ran " +
      toolsUsed.length +
      " tool(s) before interruption: " +
      toolsUsed.join(", ") +
      "*";
  }
  clearTimeout(_taskTimeoutHandle);
  logger.debug(
    `[SDK:Agent] S3: Error caught (${(e.message || String(e)).slice(0, 60)}) but ${toolsUsed.length} tool(s), ${fullText.length} chars \u2014 DELIVERING (not cascading)`,
  );
  // FIX 2026-09-14 (Brian): say WHY it stopped, and expose the failure so the
  // caller can cool the dead key down instead of re-picking it next turn.
  if (_streamErrRetryable && !_fullTextIsError && fullText && !/Provider error mid-task/i.test(fullText)) {
    fullText +=
      "\n\n\u26a0\ufe0f *(Provider error mid-task \u2014 " +
      String(_streamError).slice(0, 140) +
      ". I will route around that provider on your next message.)*";
  }
  // [W1212 2026-12-12] Return the shape this header documents: { fullText, response }.
  // Until now this returned the response object alone, so the call site's
  // `_s3rd.fullText` and `_s3rd.response` were both undefined and the partial it
  // says it is delivering never left the agent (measured: HugoDay keep-alive.out
  // 2026-12-11 18:50:19 / 19:06:08 UTC — "DELIVERING", then the relay's
  // "Fallback: runtimeResult null" in the same second). Present since the body was
  // extracted on 2026-10-26 (16841e247).
  const response = {
    content: fullText,
    provider,
    model: modelName,
    toolsUsed,
    thinking: thinkText,
    streamError: _streamError,
    streamErrorRetryable: _streamErrRetryable,
    attachments: [],
  };
  return { fullText, response };
}

module.exports = { buildS3PartialDelivery };
