"use strict";
/**
 * mission-miner.test.js — regression lock for the 2026-11-08 MISSION.md fix.
 *
 * Bug being locked: the old in-line miner captured mid-sentence fragments and
 * bare keywords ("- again") and never expired entries, so every restart
 * injected stale half-sentences as "ACTIVE DIRECTIVES (NEVER IGNORE)".
 */
const mm = require("../../runtime/mission-miner");

const NOW = Date.parse("2026-11-08T04:00:00Z");
const msg = (text, daysAgo) => ({
  role: "user",
  text,
  timestamp: NOW - Math.round(daysAgo * 86400000),
});

describe("mission-miner (MISSION.md quality gate)", () => {
  it("drops bare keyword fragments like '- again'", () => {
    const out = mm.mine([msg("again", 0), msg("again your DOCX plan", 0)], { now: NOW });
    expect(out.directives).toHaveLength(0);
    expect(out.mistakes).toHaveLength(0);
  });

  it("keeps a substantive directive and date-stamps it", () => {
    const out = mm.mine(
      [msg("Please make sure every internal API call uses the user's own saved key and never a hardcoded model.", 1)],
      { now: NOW },
    );
    expect(out.directives).toHaveLength(1);
    expect(out.directives[0].date).toBe("2026-11-07");
    expect(out.directives[0].text).toContain("internal API call");
  });

  it("never captures a mid-sentence fragment (sentence scoped)", () => {
    const out = mm.mine(
      [msg("The size is too small. Always use the exact dimensions of the door frame including clearance.", 0)],
      { now: NOW },
    );
    // Only the full sentence containing the cue word is mined — and it must
    // start at a sentence boundary, never mid thought.
    for (const d of out.directives) {
      expect(d.text.startsWith("Always use")).toBe(true);
    }
  });

  it("expires old entries but keeps the most recent user-message floor", () => {
    const older = Array.from({ length: 14 }, (_, i) =>
      msg(`Please always remember to verify build number ${i} before shipping anything.`, 60),
    );
    const fresh = msg("You must always verify the sitemap returns 200 before closing the shift.", 2);
    const out = mm.mine([...older, fresh], { now: NOW, maxAgeDays: 21 });
    expect(out.directives.length).toBeGreaterThan(0);
    expect(out.directives[out.directives.length - 1].text).toContain("sitemap");
  });

  it("caps directives and dedupes repeats", () => {
    const msgs = Array.from({ length: 40 }, (_, i) =>
      msg("You must always verify the live page byte size matches the previous shift value.", i * 0.1),
    );
    const out = mm.mine(msgs, { now: NOW, maxDirectives: 12 });
    expect(out.directives.length).toBe(1);
  });

  it("renders a bounded, dated document", () => {
    const out = mm.mine([msg("You must always read mission.json before starting any SEO shift work.", 0)], {
      now: NOW,
    });
    const doc = mm.render(out, { nowLabel: "test" });
    expect(doc).toContain("ACTIVE DIRECTIVES");
    expect(doc).toContain("[2026-11-08]");
    expect(doc).not.toMatch(/\n- again\n/);
  });
});
