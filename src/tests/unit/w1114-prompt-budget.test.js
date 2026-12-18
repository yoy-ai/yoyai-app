// W1114 — prompt-budget: the request must fit the model window.
// Root cause of 2026-11-12 Grace: history-cap.js bounds the STORED file at 2 MB
// (~500K tokens) so a 1.24 MB history passed storage and blew the model limit on
// every turn ("Prompt exceeds max length" x11) -> failure loop -> 18x repeated
// status block inside one 122,838-char assistant message.
import { describe, it, expect } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { applyPromptBudget, CHARS_PER_TOKEN, SAFETY_RATIO } = require("../../runtime/sdk/prompt-budget.js");

const mk = (role, chars, tag = "") => ({
  role,
  content: "x".repeat(chars) + tag,
});

describe("W1114 prompt-budget", () => {
  it("leaves a small history untouched (same reference)", () => {
    const msgs = [mk("system", 100), mk("user", 100), mk("assistant", 100)];
    const r = applyPromptBudget(msgs, { maxChars: 10000 });
    expect(r.dropped).toBe(0);
    expect(r.messages).toBe(msgs);
  });

  it("drops oldest messages to fit the budget", () => {
    const msgs = [];
    for (let i = 0; i < 50; i++) msgs.push(mk(i % 2 ? "assistant" : "user", 1000, `#${i}`));
    const r = applyPromptBudget(msgs, { maxChars: 12000, keepTail: 4 });
    expect(r.dropped).toBeGreaterThan(0);
    const totalKept = r.messages.reduce((n, m) => n + m.content.length, 0);
    expect(totalKept).toBeLessThanOrEqual(12000 + 6 * 1000); // budget + protected tail
    // newest message always survives
    expect(r.messages[r.messages.length - 1].content).toContain("#49");
  });

  it("never drops a system message", () => {
    const msgs = [
      mk("system", 5000, "#sys1"),
      ...Array.from({ length: 30 }, (_, i) => mk("user", 1000, `#${i}`)),
      mk("system", 5000, "#sys2"),
    ];
    const r = applyPromptBudget(msgs, { maxChars: 9000, keepTail: 3 });
    const systems = r.messages.filter((m) => m.role === "system");
    expect(systems).toHaveLength(2);
    expect(systems[0].content).toContain("#sys1");
    expect(systems[1].content).toContain("#sys2");
  });

  it("always keeps the newest messages even when they alone exceed the budget", () => {
    const msgs = [mk("user", 100), mk("user", 50000, "#huge")];
    const r = applyPromptBudget(msgs, { maxChars: 1000, keepTail: 2 });
    expect(r.messages).toHaveLength(2);
  });

  it("budget derives from the model window when maxChars is not given", () => {
    const r = applyPromptBudget([mk("user", 10)], { windowTokens: 100000 });
    expect(r.budget).toBe(Math.floor(100000 * CHARS_PER_TOKEN * SAFETY_RATIO));
  });

  it("counts array-content parts, not just strings", () => {
    const msgs = [
      { role: "user", content: [{ type: "text", text: "a".repeat(5000) }] },
      { role: "user", content: "b".repeat(5000) },
    ];
    const r = applyPromptBudget(msgs, { maxChars: 6000, keepTail: 1 });
    expect(r.dropped).toBe(1);
  });

  it("is deterministic and never mutates input", () => {
    const msgs = Array.from({ length: 20 }, (_, i) => mk("user", 500, `#${i}`));
    const before = JSON.stringify(msgs);
    const a = applyPromptBudget(msgs, { maxChars: 5000, keepTail: 2 });
    const b = applyPromptBudget(msgs, { maxChars: 5000, keepTail: 2 });
    expect(JSON.stringify(msgs)).toBe(before);
    expect(a.messages.length).toBe(b.messages.length);
  });

  it("handles empty/junk input", () => {
    expect(applyPromptBudget([]).dropped).toBe(0);
    expect(applyPromptBudget(null).dropped).toBe(0);
  });
});
