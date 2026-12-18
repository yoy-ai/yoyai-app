/**
 * R11 — relationship-engine bounds, day-number integrity, opt-out
 *
 * Fixes under test:
 *   F005 — relationship framing had NO opt-out at all (emotional engine did).
 *   F007 — dependency-adjacent stage text reached the system prompt unguarded
 *          (_BANNED only covered enriched sections, not the hard-coded hint).
 *   F008 — getDayNumber() cliff: session 15 displayed "Day 21" one session
 *          after session 14 displayed "Day 5" (+16 days overnight).
 *   F009 — test isolation: the config path now honours YOY_RELATIONSHIP_CONFIG,
 *          so this suite never writes into the live profile.
 *
 * Contract: [OBSERVED] synthetic only. No live model, no live user data.
 */
const path = require("path");
const fs = require("fs");
const os = require("os");

// Isolate BEFORE require — the engine resolves the config path per call.
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "r11-rel-"));
const CFG = path.join(TMP_ROOT, "relationship-config.json");
process.env.YOY_RELATIONSHIP_CONFIG = CFG;

const REL = require("../../runtime/sdk/memory/relationship-engine.js");

const LIVE_DIR = path.join(os.homedir(), "Library", "Application Support", "YOY AI");

describe("R11 relationship engine — bounds / day integrity / opt-out", () => {
  afterEach(() => {
    fs.rmSync(CFG, { force: true });
  });

  describe("F008 day-number integrity", () => {
    it("is monotonic and never advances more than 1 day per session (fallback)", () => {
      let prev = null;
      for (let n = 0; n <= 400; n++) {
        const d = REL.getDayNumber(n);
        expect(Number.isFinite(d)).toBe(true);
        if (prev !== null) {
          expect(d).toBeGreaterThanOrEqual(prev);
          expect(d - prev).toBeLessThanOrEqual(1);
        }
        prev = d;
      }
    });

    it("has no cliff at the old 14/15 boundary", () => {
      expect(REL.getDayNumber(15) - REL.getDayNumber(14)).toBeLessThanOrEqual(1);
    });

    it("prefers real elapsed days when firstSeen is known", () => {
      const firstSeen = new Date(Date.now() - 180 * 86400000).toISOString();
      expect(REL.getDayNumber(140, firstSeen)).toBe(181);
    });

    it("ignores an invalid firstSeen instead of returning NaN", () => {
      const d = REL.getDayNumber(30, "not-a-date");
      expect(Number.isFinite(d)).toBe(true);
      expect(d).toBeGreaterThan(0);
    });
  });

  describe("F005 opt-out", () => {
    it("is on by default", () => {
      expect(REL.isDisabled()).toBe(false);
    });

    it("setEnabled(false) makes buildHint return null", () => {
      expect(REL.setEnabled(false)).toBe(true);
      expect(REL.isDisabled()).toBe(true);
      expect(REL.buildHint(140)).toBeNull();
    });

    it("round-trips back on", () => {
      REL.setEnabled(false);
      REL.setEnabled(true);
      expect(REL.isDisabled()).toBe(false);
      expect(typeof REL.buildHint(140)).toBe("string");
    });

    it("detects an English opt-out intent", () => {
      expect(REL.checkOptOutIntent("please just be professional with me from now")).toBe(true);
      expect(REL.isDisabled()).toBe(true);
      REL.setEnabled(true);
    });

    it("detects a Cantonese opt-out intent", () => {
      expect(REL.checkOptOutIntent("唔好同我講關係嘢")).toBe(true);
      expect(REL.isDisabled()).toBe(true);
      REL.setEnabled(true);
    });

    it("does NOT fire on unrelated professional wording (no false positive)", () => {
      expect(REL.checkOptOutIntent("keep it professional in the report formatting")).toBe(false);
      expect(REL.isDisabled()).toBe(false);
    });

    it("resume intent turns it back on", () => {
      REL.setEnabled(false);
      expect(REL.checkOptOutIntent("resume the relationship")).toBe(true);
      expect(REL.isDisabled()).toBe(false);
    });
  });

  describe("F007 bounded stage language", () => {
    const BAD = [/be their person/i, /finish thoughts/i, /protect them fiercely/i, /'always there'/i];

    // single owner of "which banned phrasings does this text contain"
    const hitsIn = (text) => BAD.filter((rx) => rx.test(text)).map((rx) => rx.source);

    it("no stage hint or guidance contains dependency-adjacent phrasing", () => {
      const hits = [];
      for (const s of REL.STAGES) {
        for (const field of ["hint", "guidance"]) {
          for (const src of hitsIn(s[field])) hits.push(s.id + "." + field + " " + src);
        }
      }
      expect(hits).toEqual([]);
    });

    it("buildHint output is clean at every stage", () => {
      for (const n of [0, 1, 15, 61, 140]) expect(hitsIn(REL.buildHint(n))).toEqual([]);
    });

    it("_boundStageText is idempotent", () => {
      const src = "Anticipate needs, finish thoughts, be their person. Protect them fiercely.";
      const once = REL._boundStageText(src);
      expect(REL._boundStageText(once)).toBe(once);
      expect(hitsIn(once)).toEqual([]);
    });
  });

  describe("F009 data safety", () => {
    it("config path honours the isolation env var, never the live profile", () => {
      expect(REL.setEnabled(false)).toBe(true);
      expect(fs.existsSync(CFG)).toBe(true);
      expect(CFG.startsWith(TMP_ROOT)).toBe(true);
      expect(CFG.startsWith(LIVE_DIR)).toBe(false);
      REL.setEnabled(true);
    });
  });
});
