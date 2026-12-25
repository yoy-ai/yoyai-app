/**
 * G16 — Briefing must OFFER a way forward, not just report.
 *
 * [Boss directive 2026-12-23] "the evening brief reported 8 items waiting on me and
 * then stopped — no suggestion, no way to say 'draft it'". Before this, the briefing
 * prompt asked the LLM to list unanswered email with no instruction to offer a reply
 * stance or a choice, and the briefing module had no path to the 3-choice reply card.
 *
 * Locks:
 *   1. every slot prompt (morning / afternoon / evening) carries the reply-offer rule
 *   2. the rule names the user, demands a suggestion + [A]/[B]/[C], and stays silent
 *      when nothing is waiting
 *   3. a successful briefing triggers one enquiry scan that emits real reply cards
 *   4. that trigger is fail-open — a throwing enquiry watch never fails the briefing
 */
const path = require("path");

const MOD = path.join(__dirname, "..", "..", "runtime", "routine-agent", "morning-briefing.js");

function loadFresh() {
  delete require.cache[require.resolve(MOD)];
  return require(MOD);
}

describe("w-g16 briefing reply-offer + enquiry cards", () => {
  let mb;
  beforeAll(() => {
    mb = loadFresh();
  });

  describe("reply-offer instruction", () => {
    test("exports REPLY_OFFER_INSTRUCTION as a function", () => {
      expect(typeof mb.REPLY_OFFER_INSTRUCTION).toBe("function");
    });

    test("names the user and demands a suggestion plus three choices", () => {
      const t = mb.REPLY_OFFER_INSTRUCTION("Andy");
      expect(t).toContain("waiting on Andy");
      expect(t).toContain("do not just report it");
      expect(t).toContain("Suggested reply:");
      expect(t).toContain("[A] I draft it for you");
      expect(t).toContain("[B] Give me advice first");
      expect(t).toContain("[C] I'll reply myself");
      // never fabricate: the suggestion must stay inside what the thread actually says
      expect(t).toContain("Never invent facts");
    });

    test("stays silent when nothing is waiting", () => {
      expect(mb.REPLY_OFFER_INSTRUCTION("Andy")).toContain("add no [A]/[B]/[C] choices");
    });

    test("falls back to a generic name instead of throwing", () => {
      expect(() => mb.REPLY_OFFER_INSTRUCTION()).not.toThrow();
      expect(mb.REPLY_OFFER_INSTRUCTION()).toContain("waiting on the user");
    });
  });

  describe("every slot prompt carries the rule", () => {
    const slots = ["morning", "afternoon", "evening"];
    slots.forEach((slot) => {
      test(slot + " prompt includes the reply-offer rule", () => {
        const p = mb._buildBriefingPrompt("CAL_BLOCK", "EMAIL_BLOCK", slot);
        expect(p).toContain("Reply-offer rule (mandatory)");
        expect(p).toContain("[A] I draft it for you");
        // the rule must sit AFTER the email block, i.e. it reads as an instruction
        expect(p.indexOf("Reply-offer rule")).toBeGreaterThan(p.indexOf("EMAIL_BLOCK"));
      });

      test(slot + " prompt keeps its own hard-read blocks and header", () => {
        const p = mb._buildBriefingPrompt("CAL_BLOCK", "EMAIL_BLOCK", slot);
        expect(p).toContain("EMAIL_BLOCK");
        expect(p).toContain("CAL_BLOCK");
      });
    });

    test("the three prompts remain distinct briefings", () => {
      const m = mb._buildBriefingPrompt(null, null, "morning");
      const a = mb._buildBriefingPrompt(null, null, "afternoon");
      const e = mb._buildBriefingPrompt(null, null, "evening");
      expect(m).toContain("MORNING BRIEFING");
      expect(a).toContain("AFTERNOON BRIEFING");
      expect(e).toContain("EVENING BRIEFING");
    });
  });

  describe("enquiry cards are delivered after a successful briefing", () => {
    test("source wires the scan after the execution call, before the success mark", () => {
      const fs = require("fs");
      const src = fs.readFileSync(MOD, "utf8");
      const exec = src.indexOf("const result = await _executionFn({");
      const hook = src.indexOf("await _deliverEnquiryCardsForBriefing();");
      const mark = src.indexOf("_lastBriefingTime = startedAt;");
      expect(exec).toBeGreaterThan(-1);
      expect(hook).toBeGreaterThan(exec);
      expect(mark).toBeGreaterThan(hook);
    });

    test("deliverEnquiryCards is fail-open when the enquiry watch throws", async () => {
      const loggerPath = require.resolve(path.join(__dirname, "..", "..", "runtime", "logger.js"));
      const origWarn = console.warn;
      const ewPath = require.resolve(path.join(__dirname, "..", "..", "email", "enquiry-watch.js"));
      const origEw = require.cache[ewPath];
      require.cache[ewPath] = {
        id: ewPath,
        filename: ewPath,
        loaded: true,
        exports: {
          scanOnce: async () => {
            throw new Error("boom");
          },
        },
      };
      try {
        let res;
        await expect(
          (async () => {
            res = await mb.deliverEnquiryCards();
          })(),
        ).resolves.toBeUndefined();
        expect(res).toEqual({ scanned: 0, enquiries: 0, delivered: 0 });
      } finally {
        require.cache[ewPath] = origEw;
        console.warn = origWarn;
        void loggerPath;
      }
    });

    test("reports what the enquiry scan returned", async () => {
      const ewPath = require.resolve(path.join(__dirname, "..", "..", "email", "enquiry-watch.js"));
      const origEw = require.cache[ewPath];
      require.cache[ewPath] = {
        id: ewPath,
        filename: ewPath,
        loaded: true,
        exports: {
          scanOnce: async () => ({ checked: 7, cards: 2, delivered: 1 }),
        },
      };
      try {
        await expect(mb.deliverEnquiryCards()).resolves.toEqual({
          scanned: 7,
          enquiries: 2,
          delivered: 1,
        });
      } finally {
        require.cache[ewPath] = origEw;
      }
    });
  });
});
