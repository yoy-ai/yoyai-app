/**
 * STEP 3 — DCI fact-op baseline pin (ADD / UPDATE / DELETE / NOOP)
 *
 * Purpose: lock the measured pre-improvement behaviour of FactIndex so any
 * later change to memory ops has a diffable reference.
 *
 * Three of these pins assert DESIRED behaviour (they must keep passing).
 * The NOOP pin is a CHARACTERISATION pin: it asserts the CURRENT defect
 * (duplicate inflation on restatement) so that the fix shows up as an
 * intentional test change, not a silent drift. Do not "fix" the assertion
 * without also fixing the implementation.
 *
 * Baseline measured 2026-11-08 (scripts/step3-fact-ops-baseline.js):
 *   ADD    lossless          20/20 indexed, 0 duplicates
 *   UPDATE supersedes        newest object live, older flagged + demoted
 *   DELETE hard (session)    _removeSession clears the session's facts
 *   NOOP   NOT idempotent    5 restatements of 20 facts -> 100 indexed
 *   DELETE soft (retraction) unavailable — no fact-level delete API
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
  idx._log = { info() {}, warn() {}, error() {}, debug() {} };
  return idx;
}

const f = (subject, predicate, object, category, date) => ({ subject, predicate, object, category, date });

const SET = [
  f("Boss", "lives in", "Sydney", "personal", "2026-01-10"),
  f("Boss", "works as", "director", "work", "2026-01-11"),
  f("Boss", "prefers", "Cantonese responses", "preference", "2026-02-02"),
  f("Grace", "manages", "Mac mini 2", "work_project", "2026-03-01"),
  f("David", "manages", "Mac mini 1", "work_project", "2026-03-02"),
];

describe("STEP3 fact ops — ADD", () => {
  it("ingests every fact with zero loss and zero duplicates", () => {
    const idx = mkIndex();
    idx.addFacts(
      "s-add",
      SET.map((x) => ({ ...x })),
      "2026-03-15",
    );
    expect(idx._facts.length).toBe(SET.length);
    const keys = idx._facts.map((x) => [x.subject, x.predicate, x.object, x.date].join("|"));
    expect(new Set(keys).size).toBe(SET.length);
    // provenance defaults to the user (highest trust) on the ingest path
    expect(idx._facts.every((x) => x.provenance === "user")).toBe(true);
  });
});

describe("STEP3 fact ops — UPDATE (correction)", () => {
  it("newest object wins and the older one is flagged SUPERSEDED + demoted", () => {
    const idx = mkIndex();
    idx.addFacts("c1", [f("Boss", "lives in", "Sydney", "personal", "2026-01-10")], "2026-01-10");
    idx.addFacts("c2", [f("Boss", "lives in", "Melbourne", "personal", "2026-09-01")], "2026-09-01");
    const rows = idx.search("Boss lives in", 10);
    const live = rows.filter((x) => !x.superseded);
    const dead = rows.filter((x) => x.superseded);
    expect(live.map((x) => x.object)).toEqual(["Melbourne"]);
    expect(dead.map((x) => x.object)).toEqual(["Sydney"]);
    expect(dead[0].supersededWith).toBe("Melbourne");
    // demoted to the tail
    expect(rows[rows.length - 1].superseded).toBe(true);
  });
});

describe("STEP3 fact ops — DELETE", () => {
  it("hard delete is session-scoped and wipes that session's facts", () => {
    const idx = mkIndex();
    idx.addFacts(
      "s1",
      SET.map((x) => ({ ...x })),
      "2026-03-15",
    );
    expect(idx._facts.length).toBe(SET.length);
    idx._removeSession("s1");
    expect(idx._facts.length).toBe(0);
  });

  it("has no fact-level delete API (retraction must go through supersession)", () => {
    const idx = mkIndex();
    expect(typeof idx.deleteFact).toBe("undefined");
    expect(typeof idx.removeFact).toBe("undefined");
  });
});

describe("STEP3 fact ops — NOOP (characterisation pin)", () => {
  it("DEFECT CLOSED (2026-11-08 wire-up): restating the same facts across turns is idempotent", () => {
    const idx = mkIndex();
    for (let turn = 1; turn <= 5; turn++) {
      idx.addFacts(
        "s-noop-" + turn,
        SET.map((x) => ({ ...x })),
        "2026-03-15",
      );
    }
    // Baseline was 5 x 5 = 25 stored where 5 is correct (index inflated 1:1).
    // fact-ops is now wired into addFacts, so NOOP restatements no longer index
    // a second copy. This assertion was pre-committed by the baseline pin.
    expect(idx._facts.length).toBe(SET.length);
  });

  it("legacy inflation is still reachable via the kill switch (rollback path proven)", () => {
    const prev = process.env.YOY_FACT_OPS;
    process.env.YOY_FACT_OPS = "off";
    try {
      const idx = mkIndex();
      for (let turn = 1; turn <= 5; turn++) {
        idx.addFacts(
          "s-noop-" + turn,
          SET.map((x) => ({ ...x })),
          "2026-03-15",
        );
      }
      expect(idx._facts.length).toBe(SET.length * 5);
    } finally {
      if (prev === undefined) delete process.env.YOY_FACT_OPS;
      else process.env.YOY_FACT_OPS = prev;
    }
  });
});
