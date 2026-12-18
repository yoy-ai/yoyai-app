/**
 * D06-F001 — streaming must capture token usage on the final choices:[] chunk.
 *
 * FAIL-FIRST PROOF (regression for the bug fixed 2026-10-12):
 * streamOpenAI read `json.usage` AFTER `if (!choice) continue`. OpenAI-compatible
 * providers (OpenAI stream_options.include_usage, GLM/Z.AI, DeepSeek) deliver the
 * final usage on a chunk whose choices array is EMPTY: {"choices":[],"usage":{...}}.
 * The guard therefore discarded it — streamed turns recorded ZERO tokens, breaking
 * R04 usage attribution / R09 token accounting. The Anthropic parser already reads
 * usage unconditionally; the two now agree.
 *
 * Uses Vitest globals (describe/it/expect).
 */
const { streamOpenAI } = require("../../ai/streaming.js");

/** Build a fake fetch Response whose body streams the given SSE text. */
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

describe("D06-F001 — streamOpenAI usage capture", () => {
  it("captures usage from a final choices:[] chunk (the bug)", async () => {
    const sse =
      'data: {"choices":[{"delta":{"content":"Hi"},"finish_reason":null}]}\n\n' +
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n' +
      'data: {"choices":[],"usage":{"prompt_tokens":1234,"completion_tokens":56,"total_tokens":1290}}\n\n' +
      "data: [DONE]\n\n";
    const chunks = [];
    const result = await streamOpenAI(fakeStreamResponse(sse), (c) => chunks.push(c), null, null);

    expect(result.fullText).toBe("Hi");
    expect(result.usage).toBeTruthy();
    expect(result.usage.total_tokens).toBe(1290);
    expect(result.streamComplete).toBe(true);
  });

  it("still captures usage when it rides on a chunk that DOES carry choices", async () => {
    const sse =
      'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}],"usage":{"total_tokens":7}}\n\n' +
      "data: [DONE]\n\n";
    const result = await streamOpenAI(fakeStreamResponse(sse), null, null, null);
    expect(result.usage.total_tokens).toBe(7);
  });

  it("usage stays null when the provider never sends it", async () => {
    const sse = 'data: {"choices":[{"delta":{"content":"x"},"finish_reason":"stop"}]}\n\n';
    const result = await streamOpenAI(fakeStreamResponse(sse), null, null, null);
    expect(result.usage).toBeNull();
    expect(result.streamComplete).toBe(true);
  });

  it("a malformed middle line is ignored but does not mark the stream complete", async () => {
    const sse =
      'data: {"choices":[{"delta":{"content":"a"}}]}\n\n' + "data: {not valid json}\n\n" + 'data: {"choices":[]}\n\n';
    const result = await streamOpenAI(fakeStreamResponse(sse), null, null, null);
    expect(result.fullText).toBe("a");
    expect(result.streamComplete).toBe(false); // no finish_reason / [DONE]
    expect(result.streamStatus).toBe("incomplete");
  });
});
