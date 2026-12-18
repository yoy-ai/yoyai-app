const { createStreamStripper } = require("../chatroom/sanitize-tool-markup");
const {
  openAIStreamState,
  anthropicStreamState,
  applyOpenAIChunk,
  applyAnthropicEvent,
} = require("./streaming-events");

const STREAM_STATUS = Object.freeze({ COMPLETE: "complete", INCOMPLETE: "incomplete" });

// [beat 2026-11-17T1023] single owner of the fail-open counter (was 3x copy-paste):
// count + bounded 120-char capture + warn-once; templates byte-identical.
function makeFailOpenCounter(msg) {
  let n = 0;
  let last;
  return {
    count: () => n,
    note(d) {
      n += 1;
      last = String(d?.message || d).slice(0, 120); // [beat 1147] optional-chain equivalent of (d && d.message) || d — biome lint/complexity
    },
    warnOnce() {
      if (n > 0) console.warn(msg(n, last));
    },
  };
}
const WARN_LINE = (tag) => (n, last) =>
  `[${tag}] ${n} provider line(s) failed to parse — skipped (fail-open); last: ${last || "unknown"}`;
const WARN_TOOL = (n, last) =>
  `[streamAnthropic] ${n} tool-input block(s) had malformed JSON — executed with empty args {} (fail-open); tool: ${last || "unknown"}`;

/**
 * YOY Streaming Response Handler
 *
 * Parses Server-Sent Events from OpenAI-compatible and Anthropic providers.
 * Completion metadata is deliberately preserved so a transport cut-off is
 * never presented as a normal, successful response.
 *
 * [beat 2026-11-17T1147, queue row 7.5 COMPLEXITY BATCH 1] The read loops
 * live here; every per-chunk event-type dispatch lives in streaming-events.js
 * (single-owner handlers, verbatim-moved — behaviour byte-identical).
 */

async function streamOpenAI(response, onChunk, onToolCall, onDone) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const _stripper = createStreamStripper();
  const s = openAIStreamState(_stripper);
  // [LaneB 2026-11-09] §5: count malformed provider lines (was: silent swallow).
  const lineFail = makeFailOpenCounter(WARN_LINE("streamOpenAI"));

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop();

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        if (trimmed === "data: [DONE]") {
          s.sawDoneMarker = true;
          const tcArray = Object.values(s.toolCalls);
          if (tcArray.length > 0 && onToolCall) onToolCall(tcArray);
          continue;
        }
        if (!trimmed.startsWith("data: ")) continue;

        try {
          applyOpenAIChunk(JSON.parse(trimmed.slice(6)), s, onChunk);
        } catch (_) {
          // Ignore malformed provider lines, but do not call the stream complete.
          // [LaneB 2026-11-09] §5: counted + warn-once after loop (was silent).
          lineFail.note(_);
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  // [LaneB 2026-11-09] §5: warn-once after the stream, not per block.
  lineFail.warnOnce();
  const streamComplete = Boolean(s.finishReason || s.sawDoneMarker);
  const streamStatus = streamComplete ? STREAM_STATUS.COMPLETE : STREAM_STATUS.INCOMPLETE;
  const result = {
    fullText: s.fullText,
    reasoningText: s.reasoningText,
    mistralThinkChunks: s.mistralThinkChunks,
    usage: s.usage,
    malformedLineErrors: lineFail.count(), // [LaneB 2026-11-09] §5: carried for callers
    toolCalls: Object.values(s.toolCalls),
    finishReason: s.finishReason,
    streamComplete,
    streamStatus,
  };
  if (onDone) onDone(s.fullText, s.usage, s.finishReason, result);
  return result;
}

async function streamAnthropic(response, onChunk, onToolCall, onDone) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const _stripper = createStreamStripper();
  const toolInputFail = makeFailOpenCounter(WARN_TOOL);
  const s = anthropicStreamState(_stripper, toolInputFail);
  // [LaneB 2026-11-09] §5: count malformed provider lines (was: silent swallow).
  const lineFail = makeFailOpenCounter(WARN_LINE("streamAnthropic"));

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop();
      let currentEvent = null;

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        if (trimmed.startsWith("event: ")) {
          currentEvent = trimmed.slice(7);
          continue;
        }
        if (!trimmed.startsWith("data: ")) continue;

        try {
          applyAnthropicEvent(currentEvent, JSON.parse(trimmed.slice(6)), s, onChunk);
        } catch (_) {
          // Ignore malformed provider lines, but preserve incomplete status.
          // [LaneB 2026-11-09] §5: counted + warn-once after loop (was silent).
          lineFail.note(_);
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  if (s.toolUseBlocks.length > 0 && onToolCall) onToolCall(s.toolUseBlocks);
  // [2026-11-09] Bible §5: surface the parse-failure count — warn once after
  // the stream (not per block), and carry it in the result so callers can
  // react (same convention as 64ca4cae1 dfProbeFailures).
  toolInputFail.warnOnce();
  // [LaneB 2026-11-09] §5: warn-once after the stream (mirror of streamOpenAI).
  lineFail.warnOnce();
  const streamComplete = Boolean(s.stopReason || s.sawMessageStop);
  const streamStatus = streamComplete ? STREAM_STATUS.COMPLETE : STREAM_STATUS.INCOMPLETE;
  const result = {
    fullText: s.fullText,
    usage: s.usage,
    toolUseBlocks: s.toolUseBlocks,
    stopReason: s.stopReason,
    streamComplete,
    streamStatus,
    toolInputParseFailures: toolInputFail.count(),
    malformedLineErrors: lineFail.count(), // [LaneB 2026-11-09] §5
  };
  if (onDone) onDone(s.fullText, s.usage, s.stopReason, result);
  return result;
}

module.exports = { streamOpenAI, streamAnthropic };
