// W1112 — message-sanitizer: strict providers must never see a malformed history
// entry. Regression guard for the 2026-11-12 Fay "AI error: bad request" incident
// (45 user null-content + 79 empty assistant entries → 14 consecutive 400s).
import { describe, it, expect } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { sanitizeHistory } = require("../../runtime/sdk/message-sanitizer.js");

const L = () => {
  const seen = [];
  return { debug: (m) => seen.push(m), seen };
};

describe("W1112 message-sanitizer", () => {
  it("drops user messages with null content", () => {
    const msgs = [
      { role: "user", content: null },
      { role: "user", content: "real question" },
    ];
    const out = sanitizeHistory(msgs, L());
    expect(out).toHaveLength(1);
    expect(out[0].content).toBe("real question");
  });

  it("drops assistant messages with neither content nor tool_calls", () => {
    const msgs = [
      { role: "user", content: "hi" },
      { role: "assistant", content: null },
      { role: "assistant", content: "   " },
      { role: "assistant", content: "answer" },
    ];
    const out = sanitizeHistory(msgs, L());
    expect(out.map((m) => m.content)).toEqual(["hi", "answer"]);
  });

  it("keeps assistant messages that only carry tool_calls", () => {
    const msgs = [
      { role: "user", content: "run it" },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", function: { name: "x", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "c1", content: "ok" },
    ];
    const out = sanitizeHistory(msgs, L());
    expect(out).toHaveLength(3);
  });

  it("drops orphan tool responses", () => {
    const msgs = [
      { role: "user", content: "hi" },
      { role: "tool", tool_call_id: "missing", content: "result" },
    ];
    const out = sanitizeHistory(msgs, L());
    expect(out).toHaveLength(1);
  });

  it("drops duplicate tool_call ids (resume double-append)", () => {
    const msgs = [
      { role: "assistant", content: null, tool_calls: [{ id: "dup", function: { name: "a", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "dup", content: "one" },
      { role: "assistant", content: null, tool_calls: [{ id: "dup", function: { name: "a", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "dup", content: "two" },
    ];
    const out = sanitizeHistory(msgs, L());
    // second call id is dropped, therefore its tool response is orphaned too
    expect(out).toHaveLength(2);
    expect(out[1].content).toBe("one");
  });

  it("returns the SAME array reference when the history is already clean", () => {
    const msgs = [
      { role: "user", content: "hi" },
      { role: "assistant", content: "hello" },
    ];
    const out = sanitizeHistory(msgs, L());
    expect(out).toBe(msgs);
  });

  it("never mutates content of kept messages", () => {
    const msgs = [
      { role: "user", content: "  keep my spacing  " },
      { role: "assistant", content: "ok" },
    ];
    const out = sanitizeHistory(msgs, L());
    expect(out[0].content).toBe("  keep my spacing  ");
  });

  it("handles the real Fay shape: 500 msgs with 124 malformed", () => {
    const msgs = [];
    for (let i = 0; i < 45; i++) msgs.push({ role: "user", content: null });
    for (let i = 0; i < 79; i++) msgs.push({ role: "assistant", content: "" });
    msgs.push({ role: "user", content: "last real question" });
    msgs.push({ role: "assistant", content: "last real answer" });
    const out = sanitizeHistory(msgs, L());
    expect(out).toHaveLength(2);
    expect(out[0].content).toBe("last real question");
  });

  it("never drops a message that only carries `text` (persisted history shape)", () => {
    const msgs = [
      { role: "user", text: "real question", content: null },
      { role: "assistant", text: "real answer", content: null },
      { role: "assistant", text: "", content: null },
    ];
    const out = sanitizeHistory(msgs, L());
    expect(out).toHaveLength(2);
    expect(out[0].text).toBe("real question");
  });

  it("tolerates junk input without throwing", () => {
    expect(sanitizeHistory(null, L())).toBe(null);
    expect(sanitizeHistory([], L())).toEqual([]);
    const out = sanitizeHistory([null, undefined, 0, "x", { role: "user", content: "ok" }], L());
    expect(out).toHaveLength(1);
  });

  it("keeps attachment-only user messages", () => {
    const msgs = [
      { role: "user", content: "", attachments: [{ path: "/tmp/a.png" }] },
      { role: "assistant", content: "got it" },
    ];
    const out = sanitizeHistory(msgs, L());
    expect(out).toHaveLength(2);
  });

  // ---- sequencing rules (2026-11-12 18:58 Fay 400 replay: T11/T12 shapes) ----

  it("T11: drops a DUPLICATE tool response for the same tool_call_id", () => {
    const msgs = [
      { role: "user", content: "read it" },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", function: { name: "f", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "c1", content: "first" },
      { role: "tool", tool_call_id: "c1", content: "second" },
    ];
    const out = sanitizeHistory(msgs, L());
    const tools = out.filter((m) => m.role === "tool");
    expect(tools).toHaveLength(1);
    expect(tools[0].content).toBe("first");
  });

  it("T12: moves an interleaved user message AFTER the tool block closes", () => {
    const msgs = [
      { role: "user", content: "read it" },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", function: { name: "f", arguments: "{}" } }] },
      { role: "user", content: "(interrupt mid-run)" },
      { role: "tool", tool_call_id: "c1", content: "result" },
    ];
    const out = sanitizeHistory(msgs, L());
    const roles = out.map((m) => m.role);
    // assistant -> tool -> THEN the interrupted user message
    expect(roles).toEqual(["user", "assistant", "tool", "user"]);
  });

  it("synthesises a stub response for an unanswered tool_call", () => {
    const msgs = [
      { role: "user", content: "go" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "a", function: { name: "f", arguments: "{}" } },
          { id: "b", function: { name: "g", arguments: "{}" } },
        ],
      },
      { role: "tool", tool_call_id: "a", content: "ok-a" },
    ];
    const out = sanitizeHistory(msgs, L());
    const tools = out.filter((m) => m.role === "tool");
    expect(tools).toHaveLength(2);
    expect(tools.map((t) => t.tool_call_id).sort()).toEqual(["a", "b"]);
    const stub = tools.find((t) => t.tool_call_id === "b");
    expect(stub.content).toBe("(no result recorded)");
  });

  it("card-only assistant entry becomes a text placeholder on the wire", () => {
    const msgs = [
      { role: "user", content: "send the file" },
      { role: "assistant", content: null, text: "", richCards: [{ t: "file" }] },
    ];
    const out = sanitizeHistory(msgs, L());
    expect(out).toHaveLength(2);
    expect(out[1].role).toBe("assistant");
    expect(typeof out[1].content).toBe("string");
    expect(out[1].content.length).toBeGreaterThan(0);
  });

  it("back-to-back tool blocks each close cleanly", () => {
    const msgs = [
      { role: "user", content: "go" },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", function: { name: "f", arguments: "{}" } }] },
      { role: "assistant", content: null, tool_calls: [{ id: "c2", function: { name: "g", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "c1", content: "r1" },
      { role: "tool", tool_call_id: "c2", content: "r2" },
    ];
    const out = sanitizeHistory(msgs, L());
    const roles = out.map((m) => m.role);
    // Block1 closes when block2 opens (synth for c1 — its real response r1 arrives
    // too late to legally follow assistant#c1, so it is dropped). DeepSeek requires
    // tool responses IMMEDIATELY after their tool_calls message; inserting r1 back
    // would recreate the 400 this sanitizer exists to prevent.
    expect(roles).toEqual(["user", "assistant", "tool", "assistant", "tool"]);
    const c1Tool = out.find((m) => m.role === "tool" && m.tool_call_id === "c1");
    expect(c1Tool.content).toBe("(no result recorded)");
    const c2Tool = out.find((m) => m.role === "tool" && m.tool_call_id === "c2");
    expect(c2Tool.content).toBe("r2");
  });
});
