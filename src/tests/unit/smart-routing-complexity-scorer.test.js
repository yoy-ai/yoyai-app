/**
 * Complexity scorer — the signal source for auto smart routing.
 *
 * Before this module SmartRouter only read the user's priorityList and never looked at
 * WHAT was asked: "hi" and "refactor this module" both went to the same model. These
 * tests pin the three properties the router depends on:
 *   1. cheap chat scores low / hard work scores high (or the router routes backwards),
 *   2. the four tier boundaries are exact (a floating boundary silently re-routes work),
 *   3. Chinese/Cantonese prompts score like their English equivalents (YOY users write
 *      Cantonese; an English-only keyword list scores the hardest prompts as SIMPLE).
 */
import { describe, it, expect } from "vitest";
import { scoreComplexity, tierOf, requirementsFor, TIER_BOUNDS } from "../../chatroom/complexity-scorer.js";

describe("complexity scorer — tiering", () => {
  it("scores a greeting as SIMPLE", () => {
    const r = scoreComplexity("hi");
    expect(r.tier).toBe("SIMPLE");
    expect(r.score).toBeLessThan(0.15);
  });

  it("scores a Cantonese analysis question as COMPLEX or above", () => {
    const r = scoreComplexity("幫我分析呢個架構嘅問題，點解會慢？");
    expect(r.score).toBeGreaterThanOrEqual(0.35);
    expect(["COMPLEX", "REASONING"]).toContain(r.tier);
    expect(r.signals.reasoningMarkers).toBe(1);
  });

  it("detects code presence", () => {
    const r = scoreComplexity("refactor this module: function foo(){ return 1 }");
    expect(r.signals.codePresence).toBe(1);
    expect(r.score).toBeGreaterThanOrEqual(0.3);
  });

  it("does not drop to SIMPLE when the same request is in Chinese", () => {
    const en = scoreComplexity("explain why this database schema is slow");
    const zh = scoreComplexity("解釋一下點解呢個資料庫 schema 咁慢");
    expect(zh.score).toBeGreaterThanOrEqual(en.score - 0.05);
  });

  it("is deterministic and never throws on empty / null input", () => {
    expect(scoreComplexity("").tier).toBe("SIMPLE");
    expect(scoreComplexity("").score).toBe(0);
    expect(scoreComplexity(null).tier).toBe("SIMPLE");
    expect(scoreComplexity(undefined).score).toBe(0);
    expect(scoreComplexity({ text: "hi" }).tier).toBe("SIMPLE");
  });

  it("accepts message-part arrays", () => {
    const r = scoreComplexity([{ type: "text", text: "analyse this algorithm trade-off" }]);
    expect(r.score).toBeGreaterThan(0);
    expect(r.signals.reasoningMarkers).toBe(1);
  });
});

describe("complexity scorer — exact tier boundaries", () => {
  it("maps the four tiers at the documented boundaries (0.15 / 0.35 / 0.60)", () => {
    expect(TIER_BOUNDS).toEqual([0.15, 0.35, 0.6]);
    expect(tierOf(0)).toBe("SIMPLE");
    expect(tierOf(0.149)).toBe("SIMPLE");
    expect(tierOf(0.15)).toBe("MEDIUM");
    expect(tierOf(0.349)).toBe("MEDIUM");
    expect(tierOf(0.35)).toBe("COMPLEX");
    expect(tierOf(0.599)).toBe("COMPLEX");
    expect(tierOf(0.6)).toBe("REASONING");
    expect(tierOf(1)).toBe("REASONING");
  });

  it("requirementsFor gives a distinct preference per tier", () => {
    expect(requirementsFor("SIMPLE").prefer).toBe("cheapest");
    expect(requirementsFor("MEDIUM").prefer).toBe("balanced");
    expect(requirementsFor("COMPLEX").reasoning).toBe(true);
    expect(requirementsFor("REASONING").prefer).toBe("strongest");
  });
});

/**
 * [2026-12-23] Two blind spots measured on real prompts.
 * Before: "write a python script …" scored 0.004 SIMPLE (a coding job routed to the
 * cheapest model) and "prove … step by step" scored 0.253 MEDIUM (never a reasoner).
 */
describe("complexity scorer — natural-language asks", () => {
  it("scores a plain-English coding ask as code presence", () => {
    const r = scoreComplexity("write a python script to parse the csv and dedupe");
    expect(r.signals.codePresence).toBe(1);
    expect(r.tier).toBe("MEDIUM");
    expect(requirementsFor(r.tier, r.signals).coding).toBe(true);
  });

  it("scores a Cantonese coding ask as code presence", () => {
    const r = scoreComplexity("幫我寫個 function 去 parse CSV");
    expect(r.signals.codePresence).toBe(1);
    expect(requirementsFor(r.tier, r.signals).coding).toBe(true);
  });

  it("escalates two distinct reasoning markers from MEDIUM to COMPLEX", () => {
    const r = scoreComplexity("prove this is undecidable, step by step");
    expect(r.tier).toBe("COMPLEX");
    expect(requirementsFor(r.tier, r.signals).reasoning).toBe(true);
  });

  it("keeps a single-marker 'why' question at MEDIUM (no over-eager promotion)", () => {
    const r = scoreComplexity("why is the sky blue");
    expect(r.tier).toBe("MEDIUM");
    expect(requirementsFor(r.tier, r.signals).reasoning).toBe(false);
  });
});

/**
 * [2026-12-24] Case sensitivity — CODING_REQUEST_RE and TECHNICAL_RE had no /i flag, so an
 * English sentence that STARTS with a capital verb scored like chit-chat:
 *   "Write a Python script that parses a CSV…"  0.005 SIMPLE  (codePresence 0)
 *   the same sentence lowercased                0.305 MEDIUM  (codePresence 1)
 * and API / SQL / JWT / CORS written in caps never counted as a technical term.
 */
describe("complexity scorer — capitalised English (regression)", () => {
  it("detects a sentence-initial coding ask (Write a Python script …)", () => {
    const r = scoreComplexity("Write a Python script that parses a CSV and computes the top 10 customers by revenue");
    expect(r.signals.codePresence).toBe(1);
    expect(r.tier).not.toBe("SIMPLE");
    expect(requirementsFor(r.tier, r.signals).coding).toBe(true);
  });

  it("counts technical terms written in caps (API / SQL / JWT / CORS)", () => {
    expect(scoreComplexity("How do I fix the CORS error on my API endpoint").signals.technicalTerms).toBe(1);
    expect(scoreComplexity("Explain the JWT flow").signals.technicalTerms).toBe(1);
  });

  it("does not change cheap chat or a plain 'why' question", () => {
    expect(scoreComplexity("hi").tier).toBe("SIMPLE");
    expect(scoreComplexity("why is the sky blue").tier).toBe("MEDIUM");
  });
});
