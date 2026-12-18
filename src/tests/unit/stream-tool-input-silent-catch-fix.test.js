/**
 * Pin test — streamAnthropic tool-input silent-catch fix (2026-11-09, Bible §5).
 *
 * WHY (audited 2026-11-09): streamAnthropic's content_block_stop handler did
 * `catch (_) { input = {} }` — malformed tool-input JSON silently became
 * empty args. The agent then invoked the tool with ZERO arguments and nobody
 * knew why (invisible provider truncation / malformed partial_json).
 *
 * This test pins:
 *   1. Malformed input fails open to {} (unchanged) AND is counted.
 *   2. The warn fires ONCE after the stream with the failing tool's name.
 *   3. Valid JSON parses normally — zero warns, zero noise, count 0.
 *   4. The result payload carries toolInputParseFailures for callers.
 */

const { streamAnthropic } = require("../../ai/streaming.js");

function makeResponse(sse) {
  let done = false;
  return {
    body: {
      getReader: () => ({
        read: async () => {
          if (done) return { done: true };
          done = true;
          return { done: false, value: new TextEncoder().encode(sse) };
        },
        releaseLock() {},
      }),
    },
  };
}

function captureWarns() {
  const warns = [];
  const orig = console.warn;
  console.warn = (m) => warns.push(String(m));
  return {
    warns,
    restore: () => {
      console.warn = orig;
    },
  };
}

describe("streamAnthropic tool-input silent-catch fix", () => {
  it("malformed tool JSON fails open to {} AND is counted + warned with tool name", async () => {
    const sse =
      [
        'event: message_start\ndata: {"message":{"usage":{"input_tokens":1}}}',
        'event: content_block_start\ndata: {"content_block":{"type":"tool_use","id":"t1","name":"read_file"}}',
        'event: content_block_delta\ndata: {"delta":{"type":"input_json_delta","partial_json":"{not-json"}}',
        "event: content_block_stop\ndata: {}",
        'event: message_delta\ndata: {"delta":{"stop_reason":"tool_use"}}',
        "event: message_stop\ndata: {}",
      ].join("\n\n") + "\n\n";
    const { warns, restore } = captureWarns();
    let toolSeen = null;
    try {
      const r = await streamAnthropic(
        makeResponse(sse),
        null,
        (t) => {
          toolSeen = t[0];
        },
        null,
      );
      expect(JSON.stringify(toolSeen.input)).toBe("{}"); // fail-open unchanged
      expect(r.toolInputParseFailures).toBe(1); // counted
      expect(warns.some((w) => w.includes("read_file"))).toBe(true); // tool name, not "unknown"
      expect(warns.filter((w) => w.includes("tool-input"))).toHaveLength(1); // once, not per block
      expect(r.streamComplete).toBe(true); // completion semantics intact
    } finally {
      restore();
    }
  });

  it("valid tool JSON: parses normally, 0 warns, 0 noise, count 0", async () => {
    const sse =
      [
        'event: content_block_start\ndata: {"content_block":{"type":"tool_use","id":"t2","name":"calc"}}',
        'event: content_block_delta\ndata: {"delta":{"type":"input_json_delta","partial_json":"{\\"x\\":1}"}}',
        "event: content_block_stop\ndata: {}",
        'event: message_delta\ndata: {"delta":{"stop_reason":"end_turn"}}',
        "event: message_stop\ndata: {}",
      ].join("\n\n") + "\n\n";
    const { warns, restore } = captureWarns();
    try {
      const r = await streamAnthropic(makeResponse(sse), null, null, null);
      expect(r.toolInputParseFailures).toBe(0);
      expect(warns).toHaveLength(0);
      expect(JSON.stringify(r.toolUseBlocks[0].input)).toBe('{"x":1}');
    } finally {
      restore();
    }
  });

  it("two malformed blocks: counted as 2, warned once", async () => {
    const sse =
      [
        'event: content_block_start\ndata: {"content_block":{"type":"tool_use","id":"a","name":"t_a"}}',
        'event: content_block_delta\ndata: {"delta":{"type":"input_json_delta","partial_json":"{bad"}}',
        "event: content_block_stop\ndata: {}",
        'event: content_block_start\ndata: {"content_block":{"type":"tool_use","id":"b","name":"t_b"}}',
        'event: content_block_delta\ndata: {"delta":{"type":"input_json_delta","partial_json":"{also-bad"}}',
        "event: content_block_stop\ndata: {}",
        'event: message_delta\ndata: {"delta":{"stop_reason":"tool_use"}}',
        "event: message_stop\ndata: {}",
      ].join("\n\n") + "\n\n";
    const { warns, restore } = captureWarns();
    try {
      const r = await streamAnthropic(makeResponse(sse), null, null, null);
      expect(r.toolInputParseFailures).toBe(2);
      expect(warns.filter((w) => w.includes("tool-input"))).toHaveLength(1);
      expect(r.toolUseBlocks).toHaveLength(2); // both still delivered (fail-open)
      expect(warns.some((w) => w.includes("t_b"))).toBe(true); // last failing tool named
    } finally {
      restore();
    }
  });
});
