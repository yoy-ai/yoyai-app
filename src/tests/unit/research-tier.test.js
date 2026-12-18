/**
 * Research tier auto-escalation tests — 2026-09-16
 *
 * Boss directive: research is quality-first (no token budget), and ordinary
 * users should NOT need to know to say "deep" — complex queries must
 * auto-escalate to deeper tiers on their own.
 *
 * Locks in three guarantees:
 *   1. Explicit tool arg always wins.
 *   2. The toolbar mode (light/balanced/deep) acts as a FLOOR.
 *   3. Auto-inference ESCALATES but never silently DOWNGRADES a deep query.
 */

import { describe, it, expect } from "vitest";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { _resolveResearchTier, _inferResearchTier } = require("../../tool-executor.js");

describe("research tier auto-escalation", () => {
  describe("_inferResearchTier (zero-cost heuristic)", () => {
    it("short factual query → quick", () => {
      expect(_inferResearchTier("what is 2+2")).toBe("quick");
    });

    it("medium english query → standard", () => {
      expect(_inferResearchTier("explain how the YOY scheduler decides when to wake an agent back up and why")).toBe(
        "standard",
      );
    });

    it("comparative market English query → deep", () => {
      expect(
        _inferResearchTier(
          "Compare the market landscape of EV manufacturers in Asia and Europe, including pricing trends and forecasts",
        ),
      ).toBe("deep");
    });

    it("Cantonese comparative query → deep", () => {
      expect(_inferResearchTier("比較香港同新加坡嘅樓市走勢、政策同租金回報")).toBe("deep");
    });

    it("multi-facet (comma-joined, long) → deep", () => {
      expect(
        _inferResearchTier(
          "look into solar panel costs, government rebates, installer options, and payback periods for a Sydney home",
        ),
      ).toBe("deep");
    });
  });

  describe("_resolveResearchTier (precedence)", () => {
    it("explicit depth arg always wins (even 'ultra')", () => {
      expect(_resolveResearchTier("anything at all", "ultra", {})).toBe("ultra");
      expect(_resolveResearchTier("anything at all", "quick", { research: { mode: "deep" } })).toBe("quick");
    });

    it("no mode + complex query → deep (auto-escalation without user asking)", () => {
      expect(_resolveResearchTier("Compare A vs B in depth across every market", undefined, {})).toBe("deep");
    });

    it("mode 'light' still escalates a clearly deep query (never downgrade)", () => {
      expect(_resolveResearchTier("compare A vs B in depth", undefined, { research: { mode: "light" } })).toBe("deep");
    });

    it("mode 'balanced' enforces a standard floor", () => {
      expect(_resolveResearchTier("simple question", undefined, { research: { mode: "balanced" } })).toBe("standard");
    });

    it("mode 'deep' returns deep regardless of query", () => {
      expect(_resolveResearchTier("tiny", undefined, { research: { mode: "deep" } })).toBe("deep");
    });

    it("unknown mode falls through to auto-inference", () => {
      expect(_resolveResearchTier("what is 2+2", undefined, { research: { mode: "bogus" } })).toBe("quick");
    });

    it("invalid explicit depth falls back to mode/inference", () => {
      expect(_resolveResearchTier("what is 2+2", "sideways", {})).toBe("quick");
    });

    it("never returns an unknown tier name", () => {
      const valid = ["quick", "standard", "deep", "ultra"];
      for (const topic of ["x", "compare markets", "比較市場", ""]) {
        for (const mode of [undefined, "light", "balanced", "deep"]) {
          const cfg = mode ? { research: { mode } } : {};
          expect(valid).toContain(_resolveResearchTier(topic, undefined, cfg));
        }
      }
    });
  });
});
