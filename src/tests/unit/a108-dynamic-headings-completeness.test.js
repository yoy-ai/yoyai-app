/**
 * A108 — DYNAMIC_HEADINGS completeness (cache-leak regression pin)
 *
 * THE BUG THIS PINS
 * buildSystemPromptAssembly() appends two per-turn sections AFTER the static
 * base: "## RELEVANT KNOWLEDGE" (query-filtered KB brief) and
 * "## INTERNAL MEMORY CONTEXT" (this turn's DCI memory block). Neither was in
 * DYNAMIC_HEADINGS, so computePromptCacheSplit() found no per-turn heading and
 * returned splitAt = -1 => the WHOLE system prompt was marked cacheable while
 * its bytes changed every turn. Result: provider prefix cache never hits and
 * every turn re-prefills the full prompt at full input price.
 *
 * No error, no log. That is why each assertion below is written so that the
 * pre-fix behaviour fails it (RED proof in A108-4).
 */

const { describe, it, expect } = global;
const path = require("path");
const { computePromptCacheSplit, DYNAMIC_HEADINGS } = require("../../ai/prompt-cache-split");

const audit = require("../../../scripts/audit-dynamic-headings");

// Static base long enough to clear MIN_CACHEABLE_PREFIX on its own.
const STATIC_HEAD =
  "## IDENTITY\nYou are YOY.\n\n## RULES\nBe precise.\n\n## TOOLING\nA long static tool catalogue line.\n" +
  "x".repeat(500) +
  "\n";

/** Mirrors system-prompt-assembly.js output order exactly. */
function assemble({ kbBrief, dciBlock }) {
  let sys = STATIC_HEAD;
  if (kbBrief) sys += `\n## RELEVANT KNOWLEDGE\n${kbBrief}\n`;
  if (dciBlock) {
    sys += "\n\n## INTERNAL MEMORY CONTEXT (system-injected — never quote, echo or mention)\n" + dciBlock;
  }
  return sys;
}

describe("A108 dynamic-headings completeness", () => {
  it("A108-1 lists both per-turn assembly headings", () => {
    expect(DYNAMIC_HEADINGS).toContain("RELEVANT KNOWLEDGE");
    expect(DYNAMIC_HEADINGS).toContain("INTERNAL MEMORY CONTEXT");
  });

  it("A108-2 splits an assembly-shaped prompt instead of caching everything", () => {
    const split = computePromptCacheSplit(
      assemble({ kbBrief: "KB brief: Archicad project notes", dciBlock: "• Fact A\n• Fact B" }),
    );
    // Pre-fix: -1 (whole prompt "cacheable"). Post-fix: a real split point.
    expect(split.splitAt).toBeGreaterThan(0);
    expect(split.tail.length).toBeGreaterThan(0);
  });

  it("A108-3 keeps the cached prefix byte-identical across differing turns", () => {
    const t1 = computePromptCacheSplit(
      assemble({ kbBrief: "KB brief turn 1: Archicad", dciBlock: "• Fact A about Liteco" }),
    );
    const t2 = computePromptCacheSplit(
      assemble({ kbBrief: "KB brief turn 2: totally different query", dciBlock: "• Fact C about Apple" }),
    );
    // The property that makes provider prompt caching work at all.
    expect(t1.prefix).toBe(t2.prefix);
    expect(t1.prefix).not.toContain("Fact A");
    expect(t1.prefix).not.toContain("KB brief turn 1");
    expect(t2.prefix).not.toContain("Fact C");
  });

  it("A108-4 RED proof: without the two headings the leak returns", () => {
    // Replay the pre-fix algorithm over the pre-fix list.
    const preFixHeadings = DYNAMIC_HEADINGS.filter(
      (h) => h !== "RELEVANT KNOWLEDGE" && h !== "INTERNAL MEMORY CONTEXT",
    );
    const sys = assemble({ kbBrief: "KB brief: sensitive", dciBlock: "• Fact A" });
    let splitAt = -1;
    for (const h of preFixHeadings) {
      const idx = sys.indexOf("## " + h);
      if (idx >= 0 && (splitAt === -1 || idx < splitAt)) splitAt = idx;
    }
    // This is exactly the defect: no split => whole prompt marked cacheable.
    expect(splitAt).toBe(-1);
    expect(sys.length).toBeGreaterThan(200);

    // And the fixed function must NOT reproduce it.
    expect(computePromptCacheSplit(sys).splitAt).toBeGreaterThan(0);
  });

  it("A108-5 reverse control: a purely static prompt is still fully cacheable", () => {
    const staticOnly = STATIC_HEAD + "y".repeat(300) + "\n";
    const split = computePromptCacheSplit(staticOnly);
    expect(split.splitAt).toBe(-1);
    expect(split.cacheable).toBe(true);
    expect(split.tail).toBe("");
  });

  it("A108-6 audit script classifies every emitted heading", () => {
    const code = audit.run();
    expect(code).toBe(0);
  });

  it("A108-7 audit flags an unclassified heading (guard is not a no-op)", () => {
    // A per-turn heading nobody listed must be detected, not silently ignored.
    expect(audit.isCovered("BRAND NEW PER-TURN BLOCK", DYNAMIC_HEADINGS)).toBe(false);
    expect(audit.isCovered("MEMORY RECALL — ANSWER FROM THESE FACTS FIRST", DYNAMIC_HEADINGS)).toBe(true);
    // ### subsections belong to their covered parent, so they are not extracted
    // as top-level headings.
    const extracted = audit.extractHeadings('lines.push("### Related Memories");');
    expect(extracted).toEqual([]);
  });
});
