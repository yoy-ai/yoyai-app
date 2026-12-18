/**
 * C773 刀2 — tier-aware compression input caps.
 *
 * WHY: every compression tier was handed the same 3200-char window even though
 * the deliverable differs by an order of magnitude — a TOPIC card is 3-5
 * keywords (maxTokens 100), a SUMMARY is 2-3 sentences (maxTokens 200), a
 * CONDENSED keeps ~50% of the message (maxTokens 500). Sending 3200 chars to
 * mint a keyword card is pure provider spend for no fidelity gain.
 *
 * Measured on HugoDay's live 246-message history (2026-11-08):
 *   uniform 3200              297,815 input chars per full recompute
 *   tier-aware 3200/2000/600  167,123 input chars  =  -43.9%
 *
 * [HONEST-MEASUREMENT 2026-11-08] The 43.9% above is ONE 246-msg window that
 * carried a single 275K-char message — a long-tail outlier, NOT the typical case.
 * Sliding all 29 windows over HugoDay's full 3,506-message real history:
 *   provider chars 1,618,852 -> 1,528,177 = -5.6% overall
 *   per-window median 0.3%, best 14.5%, message length p50=183 p90=2472
 * Quote 5.6% as the expected saving; 43.9% only when the long tail fires.
 * The cap only bites the long tail (median message 1003/622/549 chars), and one
 * 275K-char message was paying a 3000-char window to produce a keyword card.
 *
 * Contract locked here:
 *   1. the window is per-tier: CONDENSED 3200, SUMMARY 2000, TOPIC 600
 *   2. truncation always keeps BOTH ends plus the explicit marker (R08-F003)
 *   3. content inside the tier window is returned byte-identical
 *   4. no tier may silently receive an unbounded window
 */
const { describe, test, expect } = globalThis;
const { GraduatedSummarizer, TIERS } = require("../../runtime/sdk/graduated-summarizer.js");

const CAPS = { condensed: 3200, summary: 2000, topic: 600 };

function mkCapture() {
  const box = { input: null, calls: 0 };
  const gs = new GraduatedSummarizer();
  gs._generativeService = {
    isReady: true,
    model: "glm-5.3-flash",
    generateText: async (_p, input) => {
      box.calls++;
      box.input = input;
      return "compressed";
    },
  };
  return { gs, box };
}

/** Long text with a unique, recognisable head and tail. */
function longText(n) {
  return (
    "HEAD-ANCHOR-" + "h".repeat(Math.max(0, n / 2)) + "M".repeat(Math.max(0, n / 2)) + "-TAIL-ANCHOR-DECISION-APPROVED"
  );
}

describe("C773 刀2 — tier-aware input caps", () => {
  for (const [tierName, cap] of Object.entries(CAPS)) {
    test(`${tierName}: long content is cut to ~${cap} chars, both ends survive`, async () => {
      const { gs, box } = mkCapture();
      const text = longText(9000);
      await gs._compressMessage(text, tierName);

      expect(box.calls).toBe(1);
      expect(box.input.length).toBeLessThanOrEqual(cap + 60); // window + marker
      expect(box.input).toContain("[...middle truncated for compression...]");
      expect(box.input.startsWith("HEAD-ANCHOR-")).toBe(true); // head survives
      expect(box.input.endsWith("-TAIL-ANCHOR-DECISION-APPROVED")).toBe(true); // tail survives
    });

    test(`${tierName}: content inside the window passes through byte-identical`, async () => {
      const { gs, box } = mkCapture();
      const text = "Z".repeat(cap - 50);
      await gs._compressMessage(text, tierName);
      expect(box.input).toBe(text);
      expect(box.input).not.toContain("middle truncated");
    });
  }

  test("TOPIC window is much smaller than CONDENSED (keyword card ≠ 50% retention)", async () => {
    const { gs, box } = mkCapture();
    const text = longText(9000);
    await gs._compressMessage(text, TIERS.TOPIC);
    const topicLen = box.input.length;
    await gs._compressMessage(text, TIERS.CONDENSED);
    const condensedLen = box.input.length;
    expect(condensedLen).toBeGreaterThan(topicLen * 3);
  });

  test("every tier is bounded — no tier falls through to an unbounded window", async () => {
    const { gs, box } = mkCapture();
    const text = "Q".repeat(50000);
    for (const tier of [TIERS.CONDENSED, TIERS.SUMMARY, TIERS.TOPIC]) {
      await gs._compressMessage(text + tier, tier);
      expect(box.input.length).toBeLessThanOrEqual(3260);
    }
  });
});
