/**
 * Pin test — DCI multi-fact synthesis (2026-11-15, T2-B cat-3, queue r=4.8).
 *
 * WHY: the answer path was extractive — it surfaced ONE ranked fact and the
 * answer inherited its single-fact horizon (cat-3 multi-fact synthesis
 * 4/53 = 7.5% per queue measurement). synthesizeAnswer() composes ranked
 * facts into ONE bounded composite so multi-fact questions get every facet.
 *
 * Pins:
 *   1. Deterministic multi-fact merge — two facts about the same subject
 *      surface in ONE answer, rank order preserved.
 *   2. Bounded — values per group and groups per answer are capped.
 *   3. Additive safety — rankFacts() ordering is untouched by synthesis.
 *   4. Empty retrieval -> "" (fail-open, no fabrication).
 */
const { rankFacts, synthesizeAnswer } = require("../../memory-dci-pure/relevance-ranker.js");

const NOW = new Date("2026-11-15").getTime();
const CORPUS = [
  { subject: "Melanie", predicate: "enjoys", object: "rock climbing", category: "hobby", date: NOW - 5 * 86400000 },
  {
    subject: "Melanie",
    predicate: "enjoys",
    object: "painting landscapes",
    category: "hobby",
    date: NOW - 9 * 86400000,
  },
  { subject: "Melanie", predicate: "works as", object: "a nurse", category: "work", date: NOW - 3 * 86400000 },
  { subject: "Dave", predicate: "owns", object: "a vintage Mustang", category: "car", date: NOW - 30 * 86400000 },
];

describe("DCI multi-fact synthesis pin (relevance-ranker.js)", () => {
  it("merges two same-subject facts into ONE answer (rank order kept)", () => {
    const out = synthesizeAnswer(CORPUS, "What does Melanie enjoy?", { now: NOW });
    expect(out).toContain("rock climbing");
    expect(out).toContain("painting landscapes");
    const climbIdx = out.indexOf("rock climbing");
    const paintIdx = out.indexOf("painting landscapes");
    expect(climbIdx).toBeGreaterThan(-1);
    expect(climbIdx).toBeLessThan(paintIdx); // newer fact ranks first
  });

  it("caps values per group (bounded composite, max 6)", () => {
    const many = [];
    for (let i = 0; i < 12; i++) {
      many.push({
        subject: "Ann",
        predicate: "visited",
        object: "place number " + i,
        category: "travel",
        date: NOW - i * 86400000,
      });
    }
    const out = synthesizeAnswer(many, "Where has Ann visited?", { now: NOW, limit: 15 });
    expect(out).toContain("place number 0");
    expect(out).not.toContain("place number 6"); // _SYNTH_MAX_VALUES = 6
  });

  it("rankFacts() ordering is untouched by the synthesis layer (additive)", () => {
    const before = rankFacts(CORPUS, "Melanie", { now: NOW }).map((f) => f.object);
    synthesizeAnswer(CORPUS, "Melanie", { now: NOW });
    const after = rankFacts(CORPUS, "Melanie", { now: NOW }).map((f) => f.object);
    expect(after).toEqual(before);
    expect(before[0]).toBe("a nurse"); // newest first, unchanged
  });

  it('returns "" on empty retrieval — no fabrication', () => {
    expect(synthesizeAnswer(CORPUS, "quantum chromodynamics lagrangian", { now: NOW })).toBe("");
    expect(synthesizeAnswer([], "anything", { now: NOW })).toBe("");
  });
});
