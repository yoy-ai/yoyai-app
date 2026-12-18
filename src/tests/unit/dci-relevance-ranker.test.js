/**
 * Regression tests — DCI relevance ranker (2026-09-26)
 *
 * Guards the fix for "stale internal-memory facts glued to every message":
 * the legacy flat scorer (if score > 0 push) injected July facts whenever a
 * query contained a common word like "context"/"message"/"check".
 */
const {
  rankFacts,
  buildIdf,
  queryTerms,
  parseFactDate,
  DEFAULTS,
} = require("../../memory-dci-pure/relevance-ranker.js");

const NOW = Date.parse("2026-09-26T00:00:00Z");

const CORPUS = [
  {
    subject: "User",
    predicate: "requested",
    object: "implementation of phases 1-3",
    category: "work_task",
    date: "2026-07-11",
  },
  {
    subject: "Assistant",
    predicate: "confirmed",
    object: "all recent PRs live on main",
    category: "work_task",
    date: "2026-07-18",
  },
  {
    subject: "User",
    predicate: "requested",
    object: "detailed DOCX plan for review",
    category: "work_task",
    date: "2026-07-30",
  },
  {
    subject: "Boss",
    predicate: "prefers",
    object: "Cantonese responses always",
    category: "preference",
    date: "2026-09-25",
  },
  {
    subject: "Boss",
    predicate: "owns",
    object: "Liteco joinery business Sydney",
    category: "work_project",
    date: "2026-09-20",
  },
  {
    subject: "Boss",
    predicate: "uses",
    object: "Pure Marble Shopify store",
    category: "work_project",
    date: "2026-09-22",
  },
];

describe("relevance-ranker — core retrieval", () => {
  it("returns the relevant fact for a targeted query", () => {
    const r = rankFacts(CORPUS, "what language does Boss prefer", { now: NOW });
    expect(r.length).toBeGreaterThan(0);
    expect(r[0].object).toContain("Cantonese");
  });

  it("drops stale facts for a common-word query (the original bug)", () => {
    // "context message check" is exactly what triggered the July-fact wall.
    const r = rankFacts(CORPUS, "context message check", { now: NOW });
    expect(r.length).toBeLessThanOrEqual(1);
  });

  it("returns [] when nothing is relevant", () => {
    const r = rankFacts(CORPUS, "quantum chromodynamics lagrangian", { now: NOW });
    expect(r).toEqual([]);
  });

  it("returns [] for empty / token-less queries", () => {
    expect(rankFacts(CORPUS, "", { now: NOW })).toEqual([]);
    expect(rankFacts(CORPUS, "   ", { now: NOW })).toEqual([]);
    expect(rankFacts([], "anything", { now: NOW })).toEqual([]);
  });

  it("respects the limit", () => {
    const r = rankFacts(CORPUS, "Boss", { limit: 2, now: NOW });
    expect(r.length).toBeLessThanOrEqual(2);
  });
});

describe("relevance-ranker — recency decay", () => {
  it("outranks an older fact with an equally-relevant newer one", () => {
    const facts = [
      {
        subject: "Boss",
        predicate: "owns",
        object: "Liteco Sydney workshop",
        category: "work_project",
        date: "2026-01-01",
      },
      {
        subject: "Boss",
        predicate: "owns",
        object: "Liteco Sydney workshop",
        category: "work_project",
        date: "2026-09-25",
      },
    ];
    const r = rankFacts(facts, "Liteco Sydney workshop", { now: NOW });
    expect(r[0].date).toBe("2026-09-25");
  });

  it("parseFactDate handles ISO / epoch seconds / epoch ms", () => {
    expect(parseFactDate("2026-09-25")).toBe(Date.parse("2026-09-25"));
    expect(parseFactDate(1790000000)).toBe(1790000000000);
    expect(parseFactDate(1790000000000)).toBe(1790000000000);
    expect(parseFactDate("")).toBeNull();
  });
});

describe("relevance-ranker — diversity (MMR)", () => {
  it("does not fill the window with near-duplicate facts", () => {
    const dup = [];
    for (let i = 0; i < 8; i++) {
      dup.push({
        subject: "User",
        predicate: "requested",
        object: "detailed plan docx",
        category: "work_task",
        date: "2026-07-0" + ((i % 9) + 1),
      });
    }
    dup.push({
      subject: "Boss",
      predicate: "prefers",
      object: "Cantonese responses",
      category: "preference",
      date: "2026-09-25",
    });
    const r = rankFacts(dup, "Cantonese response preference", { now: NOW });
    expect(r.some((f) => f.object.includes("Cantonese"))).toBe(true);
  });
});

describe("relevance-ranker — IDF weighting", () => {
  it("a rare term outweighs a ubiquitous one", () => {
    // "requested" appears in almost every doc -> near-stopword. "Cantonese" is rare.
    const idf = buildIdf(CORPUS);
    expect(idf.ubiquitous.has("requested")).toBe(true);
    expect(idf.ubiquitous.has("cantonese")).toBe(false);
  });

  it("queryTerms dedupes and drops 1-char ascii noise", () => {
    const t = queryTerms("the a I Cantonese Cantonese");
    expect(t).toContain("cantonese");
    expect(t.filter((x) => x === "cantonese").length).toBe(1);
    expect(t).not.toContain("i");
  });
});

describe("relevance-ranker — FactIndex integration", () => {
  it("FactIndex.search uses the ranker (stale dropped, relevant kept)", () => {
    const { FactIndex } = require("../../memory-dci-pure/fact-extractor.js");
    const fi = new FactIndex("/tmp/dci-ranker-test");
    fi._facts = CORPUS.slice();
    const stale = fi.search("context message check", 20);
    expect(stale.length).toBeLessThanOrEqual(1);
    const good = fi.search("Cantonese language preference", 20);
    expect(good.some((f) => f.object.includes("Cantonese"))).toBe(true);
  });
});

describe("relevance-ranker — T2-W soft rescue (rescue path is alive)", () => {
  // NOTE (diagnostic-verified 13:5x): with a single-term query the term is
  // never below 0.75x the median idf, so "lyon conference badge" is STRICT,
  // not soft. The genuinely-soft facts here are the stale "misc file" bodies
  // (single body hit, idf below the rare threshold). Before the T2-W fix the
  // append-only gate required selected.length < limit, so widenCap could NEVER
  // change the output of a full list — the assertions below fail on the old
  // code and pass on the merged-pool fix.
  const stale = Array.from({ length: 3 }, (_, i) => ({
    subject: `lyon runbook ${i}`,
    predicate: "notes",
    object: `lyon deploy checklist ${i}`,
    category: "ops",
    date: "2024-01-01",
  }));
  const strictFresh = {
    subject: "lyon conference badge",
    predicate: "kept",
    object: "badge in the drawer 3F",
    category: "travel",
    date: "2026-11-15",
  };
  const junk = Array.from({ length: 2 }, (_, i) => ({
    subject: `misc file ${i}`,
    predicate: "mentions",
    object: `lyon footnote ${i}`,
    category: "ops",
    date: "2024-01-01",
  }));
  const NOW = Date.parse("2026-11-15T00:00:00Z");
  const corpus = () => [...stale, strictFresh, ...junk];

  it("default (widenCap 0) behaviour is unchanged: soft candidates never enter", () => {
    const r = rankFacts(corpus(), "lyon", { now: NOW, limit: 3 });
    expect(r.length).toBe(3);
    expect(r.some((f) => f.subject.startsWith("misc file"))).toBe(false);
  });

  it("rescue is alive: bounded soft candidates enter and displace strict ones even when the list is full", () => {
    // Old dead gate: selected.length === limit -> soft could never enter.
    // New shape: top-K soft compete by MMR; a diverse soft candidate may win a slot.
    const r = rankFacts(corpus(), "lyon", { now: NOW, limit: 3, widenCap: 2 });
    expect(r.length).toBeLessThanOrEqual(3);
    expect(r.some((f) => f.subject.startsWith("misc file"))).toBe(true);
    // the fresh strict fact still outranks everything
    expect(r[0].subject).toBe("lyon conference badge");
  });

  it("rescue stays bounded: output never exceeds limit even with a large widenCap", () => {
    const r = rankFacts(corpus(), "lyon", { now: NOW, limit: 2, widenCap: 10 });
    expect(r.length).toBeLessThanOrEqual(2);
    expect(r[0].subject).toBe("lyon conference badge");
  });
});
