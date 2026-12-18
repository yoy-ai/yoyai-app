/**
 * R07-F001 regression: multi-valued predicates must NOT be treated as corrections.
 *
 * WHY: _applySupersession grouped by subject|predicate only, so two DIFFERENT
 * objects for a predicate that can legitimately hold many values at once were
 * treated as a correction. "Andy likes tea" (Jan) was flagged superseded by
 * "Andy likes coffee" (Mar) and rendered to the model as
 * "⚠️ SUPERSEDED [...] — CORRECTED to: coffee" — i.e. a still-true fact was
 * presented as retracted. The function's own contract says
 * "false supersession is worse than none".
 *
 * Contract preserved: genuine single-valued corrections still win
 * (see r07-fact-supersession.test.js gold set: lives in / status is).
 */
const { describe, test, expect } = globalThis;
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

const F = (subject, predicate, object, category, date) => ({ subject, predicate, object, category, date });

describe("R07-F001 multi-valued predicates are not corrections", () => {
  test("likes: two different objects BOTH survive", () => {
    const idx = mkIndex();
    const out = idx._applySupersession([
      F("Andy", "likes", "tea", "preference", "2026-01-10"),
      F("Andy", "likes", "coffee", "preference", "2026-03-02"),
    ]);
    expect(out.filter((f) => f.superseded).length).toBe(0);
    expect(out.map((f) => f.object).sort()).toEqual(["coffee", "tea"]);
  });

  test("has / owns / speaks / works with / uses stay as a set", () => {
    const idx = mkIndex();
    for (const p of ["has", "owns", "speaks", "works with", "uses"]) {
      const out = idx._applySupersession([
        F("Andy", p, "alpha", "work_project", "2026-01-01"),
        F("Andy", p, "beta", "work_project", "2026-02-01"),
      ]);
      expect(out.filter((f) => f.superseded).length).toBe(0);
    }
  });

  test("genuine single-valued correction STILL wins (contract intact)", () => {
    const idx = mkIndex();
    const out = idx._applySupersession([
      F("Andy", "lives in", "Sydney", "personal", "2026-01-10"),
      F("Andy", "lives in", "Melbourne", "personal", "2026-09-01"),
    ]);
    const dead = out.filter((f) => f.superseded);
    expect(dead.length).toBe(1);
    expect(dead[0].object).toBe("Sydney");
    expect(dead[0].supersededWith).toBe("Melbourne");
  });

  test("status correction STILL wins (existing gold contract)", () => {
    const idx = mkIndex();
    const out = idx._applySupersession([
      F("AS 3600 purchase", "status is", "not started", "work_task", "2026-10-01"),
      F("AS 3600 purchase", "status is", "completed", "work_task", "2026-10-05"),
    ]);
    expect(out.filter((f) => f.superseded).map((f) => f.object)).toEqual(["not started"]);
  });

  test("unknown predicate keeps legacy behaviour (no silent broad change)", () => {
    const idx = mkIndex();
    const out = idx._applySupersession([
      F("Thing", "frobnicates", "x", "work_project", "2026-01-01"),
      F("Thing", "frobnicates", "y", "work_project", "2026-02-01"),
    ]);
    expect(out.filter((f) => f.superseded).length).toBe(1);
  });

  test("matched case-insensitively", () => {
    const idx = mkIndex();
    const out = idx._applySupersession([
      F("Andy", "Likes", "tea", "preference", "2026-01-01"),
      F("Andy", "likes", "coffee", "preference", "2026-02-01"),
    ]);
    expect(out.filter((f) => f.superseded).length).toBe(0);
  });

  test("source contract: the guard exists in the supersession path", () => {
    const fs = require("fs");
    const src = fs.readFileSync("src/memory-dci-pure/fact-extractor.js", "utf8");
    // [silent-catch sweep re-anchor 2026-11-09] fact-extractor.js +18/-1 (silent-catch counters +
    // warn-once voices added) — pins re-verified green same-change per C771 刀3 guard-drift union rule; no assertion flips needed.
    expect(src).toMatch(/MULTI_VALUED_PREDICATES/);
    expect(src).toMatch(/if \(MULTI_VALUED_PREDICATES\.has\(f\.predicate\.toLowerCase\(\)\.trim\(\)\)\) continue;/);
  });
});
