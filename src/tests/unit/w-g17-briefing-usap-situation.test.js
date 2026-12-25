/**
 * G17 — Briefing must be CONTEXT-AWARE, not a cold report.
 *
 * [Boss directive 2026-12-24] "evening brief had plenty of email but nothing about
 * my appointments — does the briefing actually check calendar / weather, and does it
 * go through the user situation awareness registry?"
 *
 * Measured before this: the briefing module hard-read email + calendar but had
 * ZERO references to user-situation-registry, the weather line existed only in the
 * morning prompt (afternoon/evening had none), and the evening prompt asked for a
 * "tomorrow preview" while the hard-read block only carried TODAY.
 *
 * Locks:
 *   1. all 3 slot prompts carry a Weather line
 *   2. the briefing reads the USER SITUATION snapshot (single owner registry)
 *   3. the situation block is appended to the fired prompt, fail-open
 *   4. evening gets a deterministic tomorrow hard-read from the calendar cache
 */
const fs = require("fs");
const path = require("path");

const MOD = path.join(__dirname, "..", "..", "runtime", "routine-agent", "morning-briefing.js");
const SRC = fs.readFileSync(MOD, "utf8");

function loadFresh() {
  delete require.cache[require.resolve(MOD)];
  return require(MOD);
}

describe("w-g17 briefing situation awareness (USAP + weather + tomorrow)", () => {
  let mb;
  beforeAll(() => {
    mb = loadFresh();
  });

  describe("weather in every slot", () => {
    test("afternoon prompt has a Weather line", () => {
      const p = mb._buildBriefingPrompt(null, null, "afternoon");
      expect(p).toMatch(/\*\*Weather\*\*/);
    });

    test("evening prompt has a Weather line", () => {
      const p = mb._buildBriefingPrompt(null, null, "evening");
      expect(p).toMatch(/\*\*Weather\*\*/);
    });

    test("morning prompt still has a Weather line", () => {
      const p = mb._buildBriefingPrompt(null, null, "morning");
      expect(p).toMatch(/\*\*Weather\*\*/);
    });
  });

  describe("user situation snapshot (single owner registry)", () => {
    test("module reads the user-situation-registry", () => {
      expect(SRC).toContain("user-situation-registry");
    });

    test("exports _buildSituationBlock as a function", () => {
      expect(typeof mb._buildSituationBlock).toBe("function");
    });

    test("returns null or a USER SITUATION block (never throws)", () => {
      const out = mb._buildSituationBlock();
      if (out !== null) {
        expect(typeof out).toBe("string");
        expect(out).toContain("USER SITUATION");
      }
    });

    test("the fired prompt is the one carrying the situation block", () => {
      expect(SRC).toContain("_buildSituationBlock()");
      expect(SRC).toContain("finalPrompt");
    });
  });

  describe("evening tomorrow hard-read", () => {
    test("exports _buildTomorrowHardRead as a function", () => {
      expect(typeof mb._buildTomorrowHardRead).toBe("function");
    });

    test("evening branch reads tomorrow from the calendar cache", () => {
      expect(SRC).toMatch(/slot === "evening"/);
      expect(SRC).toContain("_buildTomorrowHardRead()");
      expect(SRC).toContain("peekCachedEvents");
    });
  });

  describe("fail-open + guard rails", () => {
    test("situation block failures never escape (try/catch present)", () => {
      const idx = SRC.indexOf("function _buildSituationBlock");
      expect(idx).toBeGreaterThan(-1);
      const body = SRC.slice(idx, idx + 2600);
      expect(body).toContain("try {");
      expect(body).toContain("return null;");
    });

    test("the existing 3-arg _buildBriefingPrompt call signature is untouched", () => {
      expect(SRC).toMatch(/_buildBriefingPrompt\s*\(\s*calendarBlock\s*,\s*emailFinal\s*,\s*slot\s*\)/);
    });
  });
});
