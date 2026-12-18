/**
 * W1116 — T2-G temporal answer-shape rule (#8) in the DCI memory prompt.
 *
 * Pathology (measured, frozen sample t2-samples-v1.json cat2, GraceRoy
 * 2026-11-15): temporal questions ("when / how long / how many years /
 * what year / how old") got answers that lead with a date only 5.3% of
 * the time, hedge 10.5%, median 177 chars — vs Mem0 87.7% date-led,
 * median 20 chars. Root cause: the MANDATORY MEMORY RULES block had no
 * answer-shape rule for temporal questions.
 *
 * This test pins the DELIVERED mechanism: rule #8 must exist in the
 * dciActive memory prompt, cover all five temporal triggers, demand
 * date-first + no-hedging, and sit after rule #7. Legacy path untouched.
 */
import { describe, it, expect } from "vitest";

const REPO = process.cwd();
const Engine = require(REPO + "/src/runtime/instruction-engine.js");

const TRIGGERS = ["when", "how long", "how many years", "what year", "how old"];

describe("T2-G rule #8 temporal answer shape (buildMemory dciActive)", () => {
  const engine = new Engine({}, {});
  const mem = engine.buildMemory(null, true);

  it("returns the Long-Term Memory section when dciActive", () => {
    expect(mem).not.toBeNull();
    expect(mem.title).toBe("Long-Term Memory");
    expect(mem.priority).toBe(75);
  });

  it("rule #8 exists and demands date-first", () => {
    expect(mem.content).toContain("8. TEMPORAL QUESTIONS");
    expect(mem.content).toContain("LEAD with the date or duration");
  });

  it("rule #8 bans hedging and narrative", () => {
    expect(mem.content).toContain("No hedging, no narrative");
  });

  it("rule #8 covers all five temporal triggers from the pathology", () => {
    for (const t of TRIGGERS) expect(mem.content).toContain(t);
  });

  it("rule #8 sits after rule #7 (ordered MANDATORY list)", () => {
    const i7 = mem.content.indexOf("7. Mentioned does not equal");
    const i8 = mem.content.indexOf("8. TEMPORAL QUESTIONS");
    expect(i7).toBeGreaterThan(-1);
    expect(i8).toBeGreaterThan(i7);
  });

  it("all 8 mandatory rules are present", () => {
    for (let n = 1; n <= 8; n++) {
      expect(mem.content).toMatch(new RegExp("\\n" + n + "\\. "));
    }
  });

  it("legacy non-DCI path unchanged: no memoryContext -> null section", () => {
    expect(engine.buildMemory(null, false)).toBeNull();
  });

  it("legacy non-DCI path unchanged: memoryContext passthrough without rule #8", () => {
    const legacy = engine.buildMemory("RAG CONTEXT FRAGMENT", false);
    expect(legacy.content).toBe("RAG CONTEXT FRAGMENT");
    expect(legacy.content).not.toContain("8. TEMPORAL QUESTIONS");
  });
});
