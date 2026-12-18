/**
 * R07 — DCI memory: correction/supersession gold-standard set (synthetic data only)
 *
 * Guards the "更正生效" (correction takes effect) acceptance item:
 *   - "User lives in Sydney" (old) vs "User lives in Melbourne" (new, same subject+predicate
 *     different object) ⇒ Melbourne wins; Sydney demoted + SUPERSEDED flag.
 *   - Repeat events (same subject+predicate+object, different dates) are NOT corrections.
 *   - Historical categories (travel/event/history) exempt — timeline records stay.
 *   - Superseded facts keep appear at tail with ⚠️ SUPERSEDED + replacement pointer.
 */
const { FactIndex } = require("../../memory-dci-pure/fact-extractor.js");

function mkIndex() {
  const idx = Object.create(FactIndex.prototype);
  idx._facts = [];
  idx._byEntity = new Map();
  idx._byCategory = new Map();
  idx._bySession = new Map();
  idx._loaded = true;
  idx._idf = null;
  return idx;
}

const GOLD = [
  // ── Correction case ──
  { subject: "Andy", predicate: "lives in", object: "Sydney", category: "personal", date: "2026-01-10" },
  { subject: "Andy", predicate: "lives in", object: "Melbourne", category: "personal", date: "2026-09-01" },
  // ── Repeat event (NOT a correction — same object) ──
  { subject: "Andy", predicate: "visited", object: "Japan", category: "travel", date: "2026-03-01" },
  { subject: "Andy", predicate: "visited", object: "Japan", category: "travel", date: "2026-08-01" },
  // ── Same-name people (different subjects keyed separately) ──
  { subject: "David", predicate: "manages", object: "Mac mini 1", category: "work_project", date: "2026-05-01" },
  { subject: "Grace", predicate: "manages", object: "Mac mini 2", category: "work_project", date: "2026-05-02" },
  // ── Work-status correction ──
  {
    subject: "AS 3600 purchase",
    predicate: "status is",
    object: "not started",
    category: "work_task",
    date: "2026-10-01",
  },
  {
    subject: "AS 3600 purchase",
    predicate: "status is",
    object: "completed",
    category: "work_task",
    date: "2026-10-05",
  },
  // ── Unrelated fact (control) ──
  { subject: "Boss", predicate: "prefers", object: "Cantonese responses", category: "preference", date: "2026-09-25" },
];

describe("R07 FactIndex._applySupersession — correction gold set", () => {
  it("correction wins: newest object kept, older demoted with SUPERSEDED flag", () => {
    const idx = mkIndex();
    const out = idx._applySupersession([...GOLD]);
    const live = out.filter((f) => !f.superseded);
    const dead = out.filter((f) => f.superseded);
    // Sydney superseded by Melbourne
    const sydney = dead.find((f) => f.object === "Sydney");
    const melb = live.find((f) => f.object === "Melbourne");
    expect(sydney).toBeTruthy();
    expect(sydney.supersededWith).toBe("Melbourne");
    expect(sydney.supersededBy).toBe("2026-09-01");
    expect(melb).toBeTruthy();
    // work_task status correction: "not started" superseded by "completed"
    const notStarted = dead.find((f) => f.object === "not started");
    expect(notStarted).toBeTruthy();
    expect(notStarted.supersededWith).toBe("completed");
    expect(live.some((f) => f.object === "completed")).toBe(true);
    // demoted at tail
    expect(out[0].superseded).toBeFalsy();
    expect(out[out.length - 1].superseded).toBe(true);
  });

  it("repeat events (same object, different dates) are NOT superseded", () => {
    const idx = mkIndex();
    const out = idx._applySupersession([...GOLD]);
    const japan = out.filter((f) => f.object === "Japan");
    expect(japan.length).toBe(2);
    expect(japan.every((f) => !f.superseded)).toBe(true); // travel category exempt anyway
  });

  it("same-predicate different subjects never collide (same-name safety)", () => {
    const idx = mkIndex();
    const out = idx._applySupersession([...GOLD]);
    const david = out.find((f) => f.subject === "David");
    const grace = out.find((f) => f.subject === "Grace");
    expect(david && !david.superseded).toBe(true);
    expect(grace && !grace.superseded).toBe(true);
  });

  it("travel/event/history categories are exempt from supersession", () => {
    const idx = mkIndex();
    const events = [
      { subject: "Team", predicate: "celebrated", object: "launch", category: "event", date: "2026-01-01" },
      { subject: "Team", predicate: "celebrated", object: "victory", category: "event", date: "2026-06-01" },
    ];
    const out = idx._applySupersession(events);
    expect(out.every((f) => !f.superseded)).toBe(true);
  });

  it("single fact or empty list passes through untouched", () => {
    const idx = mkIndex();
    expect(idx._applySupersession([])).toEqual([]);
    const one = [GOLD[GOLD.length - 1]];
    const out = idx._applySupersession(one);
    expect(out.length).toBe(1);
    expect(out[0].superseded).toBeFalsy();
  });

  it("formatFacts renders ⚠️ SUPERSEDED with replacement pointer (recall transparency)", () => {
    const idx = mkIndex();
    const out = idx._applySupersession([...GOLD]);
    const sydney = out.find((f) => f.object === "Sydney");
    const line = idx.formatFacts([sydney]);
    expect(line).toContain("SUPERSEDED");
    expect(line).toContain("Melbourne");
  });

  it("source guard: supersession logic must stay in search() path (no silent bypass)", () => {
    const fs = require("fs");
    const src = fs.readFileSync("src/memory-dci-pure/fact-extractor.js", "utf8");
    // [silent-catch sweep re-anchor 2026-11-09] fact-extractor.js +18/-1 (silent-catch counters +
    // warn-once voices added) — pins re-verified green same-change per C771 刀3 guard-drift union rule; no assertion flips needed.
    expect(src).toContain("return this._applySupersession(ranked);");
    expect(src).toContain("_applySupersession(ranked)");
  });
});
