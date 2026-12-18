/**
 * [beat 2026-11-17T1147, queue row 7.5] Owner pin for streaming-events.js —
 * the SSE event-type handlers extracted out of the 136-pt streamOpenAI
 * monolith (COMPLEXITY BATCH 1). The extraction was a verbatim mechanical
 * move; these pins exist so the single-owner shape cannot silently regress:
 *
 *  1. streaming.js keeps ONLY the read loops — no JSON.parse dispatch, no
 *     delta handling. The dispatch owner is streaming-events.js alone.
 *  2. Cross-chunk tool-call accumulation (id/name/arguments append).
 *  3. usage captured BEFORE the empty-choices guard (D06-F001 stays live at
 *     the owner boundary, not in the loop).
 *  4. Mistral ContentChunk[] think-chunks preserved VERBATIM for replay
 *     (W6), reasoning never leaks into fullText (W5a contract).
 *  5. Anthropic: event dispatch resets per read() chunk (an `event:` line
 *     only applies inside its own chunk), tool-input JSON seal + fail-open
 *     counter note.
 */
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { streamOpenAI, streamAnthropic } = require("../../ai/streaming.js");
const { openAIStreamState, applyOpenAIChunk, applyAnthropicEvent } = require("../../ai/streaming-events.js");

/** Build a fake fetch Response whose body streams the given SSE text (one read per line-block). */
function fakeStreamResponse(sseText) {
  const bytes = Buffer.from(sseText, "utf8");
  let sent = false;
  return {
    body: {
      getReader() {
        return {
          read() {
            if (sent) return Promise.resolve({ done: true, value: undefined });
            sent = true;
            return Promise.resolve({ done: false, value: bytes });
          },
          releaseLock() {},
        };
      },
    },
  };
}

describe("streaming-events owner pin (BATCH 1)", () => {
  it("streaming.js keeps only the read loop — dispatch lives solely in streaming-events.js", () => {
    const src = readFileSync(join(__dirname, "../../ai/streaming.js"), "utf8");
    expect(src).toContain('require("./streaming-events")');
    expect(src).toMatch(/applyOpenAIChunk\(JSON\.parse/);
    expect(src).toMatch(/applyAnthropicEvent\(currentEvent, JSON\.parse/);
    // No inline delta handling left in the loop file:
    expect(src).not.toMatch(/delta\?\.reasoning_content/);
    expect(src).not.toMatch(/toolCalls\[idx\]/);
    expect(src).not.toMatch(/normalizeContentChunks/);
    expect(src).not.toMatch(/currentToolBlock\.input \+=/);
  });

  it("cross-chunk tool-call fragments accumulate into one call by index (owner: applyToolCallDeltas via applyOpenAIChunk)", () => {
    const s = openAIStreamState(null);
    applyOpenAIChunk(
      {
        choices: [
          { delta: { tool_calls: [{ index: 0, id: "call_A", function: { name: "get_", arguments: '{"q' } }] } },
        ],
      },
      s,
    );
    applyOpenAIChunk({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '":1}' } }] } }] }, s);
    const tc = s.toolCalls[0];
    expect(tc.id).toBe("call_A");
    expect(tc.function.name).toBe("get_");
    expect(tc.function.arguments).toBe('{"q":1}');
    expect(tc.type).toBe("function");
  });

  it("usage is captured at the owner BEFORE the empty-choices guard (D06-F001 stays live)", () => {
    const s = openAIStreamState(null);
    applyOpenAIChunk({ choices: [], usage: { total_tokens: 1290 } }, s);
    expect(s.usage).toEqual({ total_tokens: 1290 });
    applyOpenAIChunk({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { total_tokens: 7 } }, s);
    expect(s.usage).toEqual({ total_tokens: 7 });
    expect(s.finishReason).toBe("stop");
  });

  it("Mistral think-chunks are preserved VERBATIM and reasoning never leaks into fullText (W6/W5a)", () => {
    const s = openAIStreamState({ push: (t) => t });
    applyOpenAIChunk(
      {
        choices: [
          {
            delta: {
              content: [
                { type: "thinking", thinking: [{ type: "text", text: "ponder" }] },
                { type: "text", text: "Hi" },
              ],
            },
          },
        ],
      },
      s,
      null,
    );
    applyOpenAIChunk({ choices: [{ delta: { reasoning_content: "deep" } }] }, s, null);
    expect(s.mistralThinkChunks).toEqual([{ type: "thinking", thinking: [{ type: "text", text: "ponder" }] }]);
    expect(s.reasoningText).toBe("ponderdeep"); // ThinkChunk.thinking ALSO accumulates (W5d contract)
    expect(s.fullText).toBe("Hi"); // stripper absent -> null state stripper not touched for array path
  });

  it("Anthropic event dispatch: an event: line only applies to data in the same chunk; tool seal counts malformed JSON (fail-open {})", () => {
    const notes = [];
    const s = {
      stripper: { push: (t) => t },
      fullText: "",
      toolUseBlocks: [],
      currentToolBlock: null,
      toolInputFail: { note: (n) => notes.push(n) },
      usage: null,
      stopReason: null,
      sawMessageStop: false,
    };
    applyAnthropicEvent("message_start", { message: { usage: { input_tokens: 11 } } }, s);
    applyAnthropicEvent("content_block_start", { content_block: { type: "tool_use", id: "t1", name: "lookup" } }, s);
    applyAnthropicEvent("content_block_delta", { delta: { type: "input_json_delta", partial_json: '{"q":' } }, s);
    applyAnthropicEvent(
      "content_block_delta",
      { delta: { type: "input_json_delta", partial_json: "NOT-JSON-EXTRA" } },
      s,
    );
    applyAnthropicEvent("content_block_stop", {}, s);
    // event:null (no event: line) must be a no-op — dispatch is per-chunk:
    applyAnthropicEvent(null, { delta: { type: "text_delta", text: "ghost" } }, s);
    applyAnthropicEvent("message_delta", { delta: { stop_reason: "tool_use" }, usage: { output_tokens: 4 } }, s);
    applyAnthropicEvent("message_stop", {}, s);

    expect(s.toolUseBlocks.length).toBe(1);
    expect(s.toolUseBlocks[0].input).toEqual({}); // malformed JSON -> fail-open {} + note
    expect(notes).toEqual(["lookup"]);
    expect(s.usage).toEqual({ prompt_tokens: 11, completion_tokens: 4 });
    expect(s.stopReason).toBe("tool_use");
    expect(s.sawMessageStop).toBe(true);
    expect(s.fullText).toBe(""); // ghost text NOT applied under event:null
  });

  it("end-to-end byte-identical contract: streamOpenAI result shape unchanged through the split", async () => {
    const sse =
      'data: {"choices":[{"delta":{"content":"Hi"}}]}\n\n' +
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"f","arguments":"{}"}}]}}]}\n\n' +
      'data: {"choices":[],"usage":{"prompt_tokens":1,"completion_tokens":2,"total_tokens":3}}\n\n' +
      "data: [DONE]\n\n";
    const chunks = [];
    const r = await streamOpenAI(fakeStreamResponse(sse), (c) => chunks.push(c), null, null);
    expect(r.fullText).toBe("Hi");
    expect(r.toolCalls).toEqual([{ id: "c1", type: "function", function: { name: "f", arguments: "{}" } }]);
    expect(r.usage.total_tokens).toBe(3);
    expect(r.streamComplete).toBe(true);
    expect(r.streamStatus).toBe("complete");
    expect(r.malformedLineErrors).toBe(0);
    expect(chunks).toEqual(["Hi"]);
  });

  it("malformed SSE data lines are counted (fail-open) and never mark the stream complete", async () => {
    const sse = 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: {BROKEN\n\n';
    const r = await streamOpenAI(fakeStreamResponse(sse), null, null, null);
    expect(r.malformedLineErrors).toBe(1);
    expect(r.fullText).toBe("ok");
    expect(r.streamComplete).toBe(false); // no finish_reason, no [DONE]
    expect(r.streamStatus).toBe("incomplete");
  });
});
