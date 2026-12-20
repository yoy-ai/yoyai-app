/**
 * Regression tests for the shared relevance layer (2026-09-26).
 *
 * Guards the fix for "junk pushed to the LLM": both the DCI fact search and
 * the Knowledge-Base full-text search used to score with a flat "+1 / +10 per
 * word" and `if (score === 0) continue` — so ANY generic word ("context",
 * "message", "check", "status") let stale, irrelevant documents through.
 *
 * rankRecords() now applies: IDF weighting -> coverage gate -> recency decay
 * -> relevance floor + relative cut + MMR. These tests lock that behaviour.
 */
const { rankRecords, buildIdfFromDocs } = require("../../memory-dci-pure/relevance-ranker.js");

function mk(id, text, date) {
  return { id, text, date };
}

describe("rankRecords — coverage gate", () => {
  it("drops a document matched only by one UBIQUITOUS term", () => {
    // "status" appears in 9/10 docs -> ubiquitous -> damped, not a rare hit.
    const docs = [];
    for (let i = 0; i < 9; i++) docs.push(mk("s" + i, "status update " + i, "2026-06-01"));
    docs.push(mk("rare", "Vaucluse marble splashback installed", "2026-09-25"));

    const out = rankRecords(docs, "status", {
      getText: (r) => r.text,
      getDate: (r) => r.date,
      limit: 10,
    });
    expect(out.map((c) => c.record.id)).toEqual([]); // gate kills single common-word hits
  });

  it("keeps a document that matches >=2 terms", () => {
    const docs = [];
    for (let i = 0; i < 9; i++) docs.push(mk("s" + i, "status update " + i, "2026-06-01"));
    docs.push(mk("rare", "Vaucluse marble splashback installed", "2026-09-25"));

    const out = rankRecords(docs, "marble splashback", {
      getText: (r) => r.text,
      getDate: (r) => r.date,
      limit: 10,
    });
    expect(out.map((c) => c.record.id)).toEqual(["rare"]);
  });
});

describe("rankRecords — IDF ranking", () => {
  it("surfaces the rare-term document at the top", () => {
    const docs = [
      mk("a", "Cantonese is the preferred spoken language", "2026-09-20"),
      mk("b", "system check request status generic noise", "2026-06-01"),
      mk("c", "system check request status generic noise", "2026-06-01"),
      mk("d", "system check request status generic noise", "2026-06-01"),
    ];
    const out = rankRecords(docs, "Cantonese language", {
      getText: (r) => r.text,
      getDate: (r) => r.date,
      limit: 10,
    });
    expect(out[0].record.id).toBe("a");
  });
});

describe("rankRecords — recency decay", () => {
  it("ranks the newer of two equally-relevant docs first", () => {
    const docs = [
      mk("old", "Vaucluse kitchen marble splashback", "2026-01-01"),
      mk("new", "Vaucluse kitchen marble splashback", "2026-09-25"),
    ];
    const out = rankRecords(docs, "vaucluse kitchen marble", {
      getText: (r) => r.text,
      getDate: (r) => r.date,
      limit: 10,
      now: Date.parse("2026-09-25"),
    });
    expect(out[0].record.id).toBe("new");
  });
});

describe("rankRecords — MMR diversity", () => {
  // Fixture chosen so relevance and diversity DISAGREE: A and B are
  // near-duplicates (B strictly better-scoring than C), while C is the
  // distinct document. Pure relevance therefore yields A,B,C — any MMR
  // weighting must promote C above B.
  const cluster = () => [
    mk("A", "vaucluse marble splashback kitchen install", "2026-09-25"),
    mk("B", "vaucluse marble splashback kitchen install render", "2026-09-25"),
    mk("C", "vaucluse marble splashback bathroom vanity quote", "2026-09-25"),
  ];
  const order = (lambda) =>
    rankRecords(cluster(), "vaucluse marble splashback", {
      getText: (r) => r.text,
      getDate: (r) => r.date,
      limit: 3,
      lambda,
      now: Date.parse("2026-09-25"),
    }).map((c) => c.record.id);

  it("lambda=1 (pure relevance) leaves the near-duplicate directly behind the top hit", () => {
    expect(order(1.0)).toEqual(["A", "B", "C"]);
  });

  it("lambda<1 promotes the DISTINCT doc above the near-duplicate", () => {
    // This is the assertion the previous version was missing. It used
    // `expect(out.length).toBeLessThanOrEqual(3)` with `limit: 3`, but
    // mmrSelect() runs `while (selected.length < n && pool.length)`, so the
    // result length is capped by `limit` by construction — that assertion
    // could never fail and the diversity stage was never exercised at all.
    const withDiversity = order(0.5);
    expect(withDiversity[0]).toBe("A");
    expect(withDiversity.slice(1)).toEqual(["C", "B"]);
    // Diversity must actually change the ranking, not just re-label it.
    expect(withDiversity).not.toEqual(order(1.0));
  });

  it("still honours limit exactly (no over-selection)", () => {
    const out = rankRecords(cluster(), "vaucluse marble splashback", {
      getText: (r) => r.text,
      getDate: (r) => r.date,
      limit: 2,
      lambda: 0.5,
      now: Date.parse("2026-09-25"),
    });
    expect(out.length).toBe(2);
  });
});

describe("buildIdfFromDocs", () => {
  it("flags ubiquitous terms and assigns lower IDF to them", () => {
    const docs = ["a status", "b status", "c status", "d unique"];
    const { idf, ubiquitous } = buildIdfFromDocs(docs);
    expect(ubiquitous.has("status")).toBe(true);
    expect(idf.get("unique")).toBeGreaterThan(idf.get("status"));
  });
});

// [w1223 2026-12-19] buildIdfFromDocs only reads the first 200 tokens per doc
// (queryTerms(d, 200)). A unique term deeper in a document therefore had no
// idf entry → rawIdf == null → `rare` stayed 0 → the coverage gate killed a
// single-term query (measured on Brian's KB: query "firesafety" → 0 hits although
// the PDF body matched). Absent-from-idf means RARE, not untrusted.
describe("[w1223] single rare term absent from the idf vocabulary still matches", () => {
  it("matches a term past the per-doc 200-token IDF window", () => {
    const docs = [mk("target", "filler ".repeat(300) + "quuxzyme", "2026-09-25")];
    for (let i = 0; i < 4; i++) docs.push(mk("f" + i, "other generic note " + i, "2026-06-01"));
    const out = rankRecords(docs, "quuxzyme", {
      getText: (r) => r.text,
      getDate: (r) => r.date,
      limit: 5,
    });
    expect(out.map((c) => c.record.id)).toEqual(["target"]);
  });
});
