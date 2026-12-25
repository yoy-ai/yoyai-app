/**
 * A107 — decorated dynamic headings must still move the cache split point.
 *
 * THE BUG THIS PINS
 * ─────────────────
 * `computePromptCacheSplit` used `indexOf("## " + heading)`. The builder writes
 * some per-turn sections with a decorative prefix before the canonical name:
 *
 *   system += `…\n## ⚡ MEMORY RECALL — ANSWER FROM THESE FACTS FIRST\n…`
 *
 * "## ⚡ MEMORY RECALL" does not contain "## MEMORY RECALL" (byte-exact), so the
 * detector returned splitAt = -1 and that per-turn memory block was served as
 * part of the *cached* prefix. The prefix then changed every turn, so the
 * provider prompt cache could never hit — the exact failure the split exists to
 * prevent, reintroduced through decoration. Measured on f23e7adfe:
 *
 *   plain  "## MEMORY RECALL"    → splitAt 402, fact in prefix: false
 *   emoji  "## ⚡ MEMORY RECALL"  → splitAt -1,  fact in prefix: TRUE   ← leak
 *
 * The fix makes decoration part of the *marker* rather than the name, so the
 * whole class (any heading × any decoration) is covered, not just this one.
 */

const { describe, it, expect } = global;
const { computePromptCacheSplit, DYNAMIC_HEADINGS } = require("../../ai/prompt-cache-split");

const STATIC_HEAD = "## IDENTITY\nYou are Grace Roy.\n" + "x".repeat(400) + "\n";

// Realistic decorations observed in the builder / mission-miner / dna-loader.
const DECORATIONS = ["", "⚡ ", "⛔️ ", "🧬 ", "📌 ", "⚠️ ", "∂ "];

describe("A107 — decorated headings still split", () => {
  it("A107-1 the production shape (boxed ⚡ MEMORY RECALL) no longer leaks", () => {
    const prompt =
      STATIC_HEAD +
      "\n═══════════════════════════════════════\n" +
      "## ⚡ MEMORY RECALL — ANSWER FROM THESE FACTS FIRST\n" +
      "═══════════════════════════════════════\n" +
      "TURN1-MEM-1 stored fact\n";

    const split = computePromptCacheSplit(prompt);

    expect(split.splitAt).toBe(prompt.indexOf("## ⚡ MEMORY RECALL"));
    expect(split.prefix).not.toContain("TURN1-MEM-1");
    expect(split.tail).toContain("TURN1-MEM-1");
  });

  it("A107-2 every dynamic heading is detected plain AND decorated", () => {
    const missed = [];
    for (const heading of DYNAMIC_HEADINGS) {
      for (const deco of DECORATIONS) {
        const prompt = STATIC_HEAD + "\n## " + deco + heading + " — body\nper-turn body\n";
        const got = computePromptCacheSplit(prompt).splitAt;
        const expected = prompt.indexOf("## " + deco + heading + " — body");
        if (expected < 0 || got !== expected) missed.push({ heading, deco, got, expected });
      }
    }
    expect(missed).toEqual([]);
  });

  it("A107-3 earliest heading still wins (decoration does not reorder)", () => {
    const prompt =
      STATIC_HEAD +
      "\n## ⚡ MEMORY RECALL — ANSWER FROM THESE FACTS FIRST\nfact\n" +
      "## ACTIVE CONTEXT\nCurrent topic: HOME\n";
    const split = computePromptCacheSplit(prompt);
    expect(split.splitAt).toBe(prompt.indexOf("## ⚡ MEMORY RECALL"));
  });

  it("A107-4 RED proof: the old byte-exact rule misses the decorated form", () => {
    // Reimplements the pre-fix detector verbatim. If this ever stops reproducing
    // the leak, this pin file is no longer testing the right thing.
    const legacySplit = (sys) => {
      let at = -1;
      for (const h of DYNAMIC_HEADINGS) {
        const idx = sys.indexOf("## " + h);
        if (idx >= 0 && (at === -1 || idx < at)) at = idx;
      }
      return at;
    };

    const prompt = STATIC_HEAD + "\n## ⚡ MEMORY RECALL — ANSWER FROM THESE FACTS FIRST\nfact\n";

    expect(legacySplit(prompt)).toBe(-1); // old detector: leak (prefix = whole prompt)
    expect(computePromptCacheSplit(prompt).splitAt).toBeGreaterThan(0); // fixed
  });

  it("A107-5 no over-split: static prompt and plain prose stay cacheable", () => {
    const staticOnly = STATIC_HEAD + "\nplain static instructions only\n";
    const s1 = computePromptCacheSplit(staticOnly);
    expect(s1.splitAt).toBe(-1);
    expect(s1.cacheable).toBe(true);
    // A numbered list / code block is not a heading.
    const withList = STATIC_HEAD + "\n1. step MEMORY RECALL\n2. step\n";
    expect(computePromptCacheSplit(withList).splitAt).toBe(-1);
  });

  it("A107-6 source guard: detector must not go back to byte-exact indexOf loop", () => {
    const src = require("fs").readFileSync(require("path").join(__dirname, "../../ai/prompt-cache-split.js"), "utf8");
    const code = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    // The pre-fix loop body is the tell.
    expect(code).not.toContain('sysContent.indexOf("## " + heading)');
    expect(code).toContain("HEADING_RE");
  });
});

// [guard-drift re-anchor 2026-12-21] pinned source touched by the cache-split unify
// (_cutAtPerTurnTail now delegates to the shared DYNAMIC_HEADINGS scanner in
// src/ai/prompt-cache-split.js, so the internal static-prefix cut and the provider
// cache split agree on where the byte-stable head ends).
// No byte/geometry assertion in this file moved — verified green by running the suite.
