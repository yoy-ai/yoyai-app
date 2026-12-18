/**
 * streaming-events.js — SSE event-type handlers for src/ai/streaming.js
 * [beat 2026-11-17T1147, queue row 7.5 COMPLEXITY BATCH 1].
 *
 * The read loops (reader/decode/buffer-split/finally-releaseLock) stay in
 * streaming.js; every per-chunk dispatch mechanism lives here as a
 * single-owner handler. All logic is a verbatim mechanical move from the
 * former 136-pt streamOpenAI monolith — behaviour is byte-identical, pinned
 * by b1-streaming-events-owner.test.js plus the 8 existing suites
 * (d06/w5a/w5b/w5d/w6/laneb/tool-markup/stream-tool-input).
 *
 * Per-stream state is a plain object made by the factories below; `s.stripper`
 * is the markup stripper (fullText is persisted to history and re-sent in
 * every later prompt, so markup must never reach it).
 */
const { normalizeContentChunks } = require("./content-chunks");

/** Per-stream state for the OpenAI-compatible parser (streamOpenAI). */
function openAIStreamState(stripper) {
  return {
    stripper,
    fullText: "",
    // [W5a m-579173a6 2026-10-23] DeepSeek reasoner streams its chain of
    // thought in delta.reasoning_content, SEPARATE from delta.content.
    // reasoningText is deliberately NOT appended to fullText: DeepSeek's API
    // REJECTS requests that feed reasoning_content back as history, and
    // fullText is persisted into history, so CoT must never leak into it.
    reasoningText: "",
    // [W6 m-579173a6] Mistral think-replay: raw delta.content ContentChunk
    // arrays (ThinkChunk + TextChunk) are preserved verbatim so the engine's
    // tool-loop can replay the full assistant message — official guidance
    // (docs.mistral.ai/capabilities/reasoning/): dropping the reasoning trace
    // across turns degrades model performance. Other providers never read it.
    mistralThinkChunks: [],
    toolCalls: {},
    usage: null,
    finishReason: null,
    sawDoneMarker: false,
  };
}

/** Per-stream state for the Anthropic parser (streamAnthropic). */
function anthropicStreamState(stripper, toolInputFail) {
  return {
    stripper,
    fullText: "",
    toolUseBlocks: [],
    currentToolBlock: null,
    toolInputFail,
    usage: null,
    stopReason: null,
    sawMessageStop: false,
  };
}

/**
 * Apply one parsed OpenAI-compatible SSE chunk to the stream state.
 * Early-returns on chunks that carry no choice (e.g. the final usage-only
 * `{"choices":[],"usage":{...}}` chunk — usage is captured BEFORE the guard).
 */
function applyOpenAIChunk(json, s, onChunk) {
  // [D06-F001 2026-10-12] Capture usage BEFORE the choice guard.
  // OpenAI-compatible providers (OpenAI stream_options.include_usage,
  // GLM/Z.AI, DeepSeek) deliver the final token usage on a chunk whose
  // choices array is EMPTY (`{"choices":[],"usage":{...}}`). Reading
  // usage after `if (!choice) continue` silently dropped it, so streamed
  // turns recorded zero tokens (broke R04/R09 usage attribution). The
  // Anthropic parser already reads usage unconditionally — this aligns them.
  if (json.usage) s.usage = json.usage;
  const choice = json.choices?.[0];
  if (!choice) return;
  if (choice.finish_reason) s.finishReason = choice.finish_reason;

  const delta = choice.delta;
  // [W7 2026-11-19] Ollama ≥0.40 thinking models stream their chain of
  // thought as delta.reasoning on the OpenAI-compatible /v1 endpoint — NOT
  // DeepSeek's delta.reasoning_content. Same contract as below: accumulate
  // into reasoningText (surfaced by provider-adapters as the assembled
  // message's reasoning_content), NEVER into fullText (persisted to history —
  // CoT fed back degrades/rejects on providers that authored it). Before
  // this capture, thinking deltas vanished at the parser: a long CoT phase
  // produced zero observable output and was byte-identical to a dead stream
  // for every downstream liveness check (the 240s idle-tier watchdog could
  // abort a healthy local thinking turn mid-thought).
  if (typeof delta?.reasoning === "string" && delta.reasoning.length > 0) {
    s.reasoningText += delta.reasoning;
  }
  if (typeof delta?.reasoning_content === "string" && delta.reasoning_content.length > 0) {
    s.reasoningText += delta.reasoning_content;
  }
  if (delta?.content) {
    applyContentDelta(delta, s, onChunk);
  }
  if (delta?.tool_calls) {
    applyToolCallDeltas(delta.tool_calls, s.toolCalls);
  }
}

/**
 * [W5d] delta.content — string OR ContentChunk[] (Mistral reasoning streams
 * deliver an array; openapi.yaml DeltaMessage.content anyOf
 * [string, null, array<ContentChunk>]). Normalize arrays ONCE here —
 * TextChunk.text → fullText (through the stripper as usual),
 * ThinkChunk.thinking → reasoningText (never fed back, same contract as
 * delta.reasoning_content).
 */
function applyContentDelta(delta, s, onChunk) {
  const _rawChunks = Array.isArray(delta.content) ? delta.content : null;
  const _dc = _rawChunks ? normalizeContentChunks(_rawChunks) : null;
  if (_rawChunks) {
    // verbatim think-chunk capture for the replay layer (mistral only)
    for (const _rc of _rawChunks) {
      if (_rc && _rc.type === "thinking") s.mistralThinkChunks.push(_rc);
    }
  }
  if (_dc) {
    if (_dc.reasoning) {
      s.reasoningText += _dc.reasoning;
      if (onChunk) onChunk(_dc.content); // surface final text as it arrives
    }
    if (_dc.content) {
      const _cleanC = s.stripper.push(_dc.content);
      if (_cleanC) {
        s.fullText += _cleanC;
        if (onChunk) onChunk(_cleanC);
      }
    }
  } else if (typeof delta.content === "string") {
    // Guarded BEFORE accumulation: fullText is persisted to history and
    // re-sent in every later prompt, so markup must never reach it — not
    // just the visible bubble.
    const _clean = s.stripper.push(delta.content);
    if (_clean) {
      s.fullText += _clean;
      if (onChunk) onChunk(_clean);
    }
  }
}

/** Accumulate streamed tool-call fragments by their index (OpenAI shape). */
function applyToolCallDeltas(toolCallDeltas, toolCalls) {
  for (const tc of toolCallDeltas) {
    const idx = tc.index ?? 0;
    if (!toolCalls[idx]) {
      toolCalls[idx] = {
        id: tc.id || "",
        type: "function",
        function: { name: "", arguments: "" },
      };
    }
    if (tc.id) toolCalls[idx].id = tc.id;
    if (tc.function?.name) toolCalls[idx].function.name += tc.function.name;
    if (tc.function?.arguments) toolCalls[idx].function.arguments += tc.function.arguments;
  }
}

/**
 * Apply one parsed Anthropic SSE data payload for the given event type.
 * `event` is the most recent `event:` line since the last read() chunk
 * (the read loop resets it per chunk — pinned by the owner test).
 */
function applyAnthropicEvent(event, json, s, onChunk) {
  switch (event) {
    case "message_start":
      if (json.message?.usage) s.usage = { prompt_tokens: json.message.usage.input_tokens };
      break;
    case "content_block_start":
      if (json.content_block?.type === "tool_use") {
        s.currentToolBlock = { id: json.content_block.id, name: json.content_block.name, input: "" };
      }
      break;
    case "content_block_delta":
      if (json.delta?.type === "text_delta" && json.delta.text) {
        const _clean = s.stripper.push(json.delta.text);
        if (_clean) {
          s.fullText += _clean;
          if (onChunk) onChunk(_clean);
        }
      }
      if (json.delta?.type === "input_json_delta" && s.currentToolBlock) {
        s.currentToolBlock.input += json.delta.partial_json || "";
      }
      break;
    case "content_block_stop":
      sealToolBlock(s);
      break;
    case "message_delta":
      if (json.delta?.stop_reason) s.stopReason = json.delta.stop_reason;
      if (json.usage?.output_tokens && s.usage) s.usage.completion_tokens = json.usage.output_tokens;
      break;
    case "message_stop":
      s.sawMessageStop = true;
      break;
    default:
      break;
  }
}

/**
 * content_block_stop: parse the accumulated tool-input JSON. [2026-11-09
 * 08:22 heartbeat] Bible §5: malformed tool-input JSON used to silently
 * become {} — the agent then invoked the tool with ZERO arguments and nobody
 * knew why. Fail-open {} stays; the failure is counted (counter name
 * deliberately matches audit COUNTER_NAME_RE — the 08:13 lesson).
 */
function sealToolBlock(s) {
  if (s.currentToolBlock) {
    try {
      s.currentToolBlock.input = JSON.parse(s.currentToolBlock.input);
    } catch (_) {
      s.toolInputFail.note(s.currentToolBlock.name || "unnamed");
      s.currentToolBlock.input = {};
    }
    s.toolUseBlocks.push(s.currentToolBlock);
    s.currentToolBlock = null;
  }
}

module.exports = { openAIStreamState, anthropicStreamState, applyOpenAIChunk, applyAnthropicEvent };
