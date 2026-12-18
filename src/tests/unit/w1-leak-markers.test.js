/**
 * W1 (2026-10-20) — leak-marker registry regression suite.
 *
 * PURPOSE: this is a FORGETTING test. Every case below is a leak that actually
 * reached a user's chatroom at least once. If any of them regresses, the suite
 * goes red before a user sees raw internal context again.
 *
 * Historical leaks covered:
 *   2026-09-24  [[INTERNAL-MEMORY-CONTEXT]] blocks echoed by the model
 *   2026-10-19  <｜｜DSML｜｜ calls> tool-call markup painted live (Brian/home)
 *   recurring   unmarked DCI headers (RELEVANT FACTS / KB PREVIEWS)
 *   recurring   __YOY_THINK__ frames mid-message
 */
import { describe, it, expect } from "vitest";

const {
  LEAK_OPEN,
  MEMORY_HEADER_PREFIXES,
  holdPrefixes,
  hasLeak,
  stripMemoryMarkers,
  stripLeaks,
} = require("../../runtime/leak-markers");

const OPEN = "[[INTERNAL-MEMORY-CONTEXT]]";
const CLOSE = "[[/INTERNAL-MEMORY-CONTEXT]]";

describe("w1 leak-markers — memory blocks", () => {
  it("strips a paired memory block, keeps surrounding prose", () => {
    const src = `Here is your answer. ${OPEN}\n📌 RELEVANT FACTS:\n• Jason is an agent\n${CLOSE}\nDone.`;
    const out = stripMemoryMarkers(src);
    expect(out).toContain("Here is your answer.");
    expect(out).toContain("Done.");
    expect(out).not.toContain("RELEVANT FACTS");
    expect(out).not.toContain(LEAK_OPEN);
  });

  it("strips an orphan open block (rest of message is injected memory)", () => {
    // Real orphan-open always carries the closing `]]` of the opener tag; only
    // the CLOSING tag is missing (that is exactly what makes it "orphan").
    const src = `Real answer. ${OPEN}\n📌 RELEVANT FACTS:\n• secret`;
    const out = stripMemoryMarkers(src);
    expect(out).toContain("Real answer.");
    expect(out).not.toContain("secret");
  });

  it("strips a stray closing marker", () => {
    expect(stripMemoryMarkers(`answer ${CLOSE} tail`)).not.toContain("INTERNAL-MEMORY");
  });

  it("strips __YOY_THINK__ frames anywhere in the message", () => {
    const out = stripMemoryMarkers(`[Additional note]: __YOY_THINK__ internal reasoning here`);
    expect(out).not.toContain("__YOY_THINK__");
    expect(out).toContain("[Additional note]:");
  });

  it("strips an UNMARKED DCI block (two-header signature)", () => {
    const src = `Answer first.\n📌 RELEVANT FACTS:\n• fact one\nKNOWLEDGE BASE PREVIEWS:\n• doc`;
    const out = stripMemoryMarkers(src);
    expect(out).toContain("Answer first.");
    expect(out).not.toContain("RELEVANT FACTS");
    expect(out).not.toContain("KNOWLEDGE BASE PREVIEWS");
  });

  it("strips the inbound attribution banner", () => {
    const src = `x [SYSTEM-INJECTED INTERNAL CONTEXT — NOT part of the user's message] y`;
    expect(stripMemoryMarkers(src)).not.toContain("SYSTEM-INJECTED INTERNAL CONTEXT");
  });
});

describe("w1 leak-markers — tool-call markup", () => {
  it("strips a DSML calls block (fullwidth bars)", () => {
    const src = `Before.\n<\uFF5C\uFF5CDSML\uFF5C\uFF5C calls>\n<\uFF5C\uFF5CDSML\uFF5C\uFF5C invoke name="read_file">\n</\uFF5C\uFF5CDSML\uFF5C\uFF5C invoke>\n</\uFF5C\uFF5CDSML\uFF5C\uFF5C calls>\nAfter.`;
    const out = stripLeaks(src);
    expect(out).toContain("Before.");
    expect(out).toContain("After.");
    expect(out).not.toContain("DSML");
  });

  it("strips a DSML calls block (ASCII bars)", () => {
    const src = `A\n<||DSML|| calls>\n<||DSML|| invoke name="x">\n</||DSML|| invoke>\n</||DSML|| calls>\nB`;
    const out = stripLeaks(src);
    expect(out).not.toContain("DSML");
    expect(out).toContain("A");
    expect(out).toContain("B");
  });

  it("strips <tool_call> and <function_call> XML blocks", () => {
    const src = `one <tool_call>{"a":1}</tool_call> two <function_call>f()</function_call> three`;
    const out = stripLeaks(src);
    expect(out).not.toContain("tool_call");
    expect(out).not.toContain("function_call");
    expect(out).toContain("one");
    expect(out).toContain("three");
  });

  it("strips <antml:invoke> blocks", () => {
    const src = `pre <antml:invoke name="read_file">body</antml:invoke> post`;
    const out = stripLeaks(src);
    expect(out).not.toContain("antml");
    expect(out).toContain("pre");
    expect(out).toContain("post");
  });

  it("strips <|python_tag|> special tokens", () => {
    expect(stripLeaks(`a <|python_tag|> b`)).not.toContain("python_tag");
  });
});

describe("w1 leak-markers — hold prefixes (live stream gate)", () => {
  it("includes every memory prefix", () => {
    const p = holdPrefixes();
    expect(p).toContain(LEAK_OPEN);
    for (const h of MEMORY_HEADER_PREFIXES) expect(p).toContain(h);
  });

  it("includes tool-markup dialects — the 2026-10-19 live-leak gap", () => {
    const p = holdPrefixes();
    expect(p).toContain("<\uFF5C\uFF5CDSML");
    expect(p).toContain("<tool_call");
    expect(p).toContain("<antml:invoke");
  });

  it("has no duplicate entries", () => {
    const p = holdPrefixes();
    expect(new Set(p).size).toBe(p.length);
  });

  it("every prefix is a usable partial-tail probe (length >= 6)", () => {
    // agent.js _tailIsPartialPrefix probes down to i=3 chars, so 6+ is plenty;
    // the shortest real prefix is "<||tool" (7 chars).
    for (const x of holdPrefixes()) expect(x.length).toBeGreaterThanOrEqual(6);
  });
});

describe("w1 leak-markers — detection", () => {
  it("detects memory marker", () => expect(hasLeak(`${OPEN} x ${CLOSE}`)).toBe(true));
  it("detects stray close", () => expect(hasLeak(CLOSE)).toBe(true));
  it("detects DSML", () => expect(hasLeak(`<||DSML|| calls>`)).toBe(true));
  it("detects tool_call", () => expect(hasLeak(`<tool_call>`)).toBe(true));
  it("detects __YOY_THINK__", () => expect(hasLeak(`__YOY_THINK__ hi`)).toBe(true));
  it("does NOT flag ordinary prose", () => {
    expect(hasLeak("The npm package tool-call-parser works fine.")).toBe(false);
  });
});

describe("w1 leak-markers — safety and idempotency", () => {
  it("never throws on non-strings", () => {
    for (const v of [null, undefined, 0, 42, {}, []]) {
      expect(() => hasLeak(v)).not.toThrow();
      expect(() => stripLeaks(v)).not.toThrow();
      expect(() => stripMemoryMarkers(v)).not.toThrow();
    }
  });

  it("leaves clean text byte-identical", () => {
    const clean = "Yes — the answer is 42.\n\nSecond paragraph with **markdown**.";
    expect(stripLeaks(clean)).toBe(clean);
    expect(stripMemoryMarkers(clean)).toBe(clean);
    expect(hasLeak(clean)).toBe(false);
  });

  it("is idempotent (second pass changes nothing)", () => {
    const src = `A ${OPEN}\n📌 RELEVANT FACTS:\n• f\n${CLOSE} B <tool_call>{}</tool_call> C`;
    const once = stripLeaks(src);
    expect(stripLeaks(once)).toBe(once);
  });

  it("preserves legitimate angle-bracket prose that is not markup", () => {
    const legit = "Use <b>bold</b> and if a || b then c.";
    expect(stripLeaks(legit)).toBe(legit);
  });
});
