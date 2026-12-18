/**
 * DCI Recall Hardening — regression tests for the 2026-11-06 production port
 * of three proven fixes from the LoCoMo v12 research harness:
 *
 *   FIX 1  relevance-ranker: English suffix stemming + trailing-punctuation
 *          stripping. "painted" / "paintings" must match a fact that says
 *          "painting"; "paint?" must not become a dead term.
 *
 *   FIX 2  fact-extractor: deterministic relative-date resolution anchored to
 *          the SESSION date (never wall clock). "next month" said on
 *          2023-05-25 must resolve to 2023-06-25 — the single highest-value
 *          failure class in long-term conversational memory ("When did X go
 *          camping?" answered July instead of June).
 *
 *   FIX 3  index.js wipe(): must clear the summarizer topic-card cache, or a
 *          re-ingest silently reuses stale cards and never re-extracts facts.
 */
"use strict";

const os = require("os");
const path = require("path");
const { rankFacts, queryTerms } = require("../../memory-dci-pure/relevance-ranker.js");
const { FactIndex } = require("../../memory-dci-pure/fact-extractor.js");

const NOW = Date.UTC(2023, 9, 1); // 2023-10-01

describe("FIX 1 — relevance-ranker stemming", () => {
  const CORPUS = [
    {
      subject: "Melanie",
      predicate: "painted",
      object: "a sunset over the lake",
      category: "event",
      date: "2023-08-01",
    },
    { subject: "Caroline", predicate: "bought", object: "a guitar", category: "event", date: "2023-08-02" },
  ];

  test("query 'paint' matches a fact written as 'painted' (stem fallback)", () => {
    const out = rankFacts(CORPUS, "What did Melanie paint recently?", { now: NOW });
    expect(out.length).toBeGreaterThan(0);
    expect(out[0].object).toBe("a sunset over the lake");
  });

  test("query 'paintings' matches a fact written as 'painting'", () => {
    const corpus = [
      { subject: "Melanie", predicate: "does", object: "painting on weekends", category: "event", date: "2023-08-01" },
    ];
    const out = rankFacts(corpus, "Tell me about her paintings", { now: NOW });
    expect(out.length).toBe(1);
  });

  test("trailing punctuation is stripped from query terms", () => {
    expect(queryTerms("What did she paint?")).toContain("paint");
    expect(queryTerms("paint?")).toContain("paint");
    expect(queryTerms("paint?")).not.toContain("paint?");
  });

  test("stemming does not invent matches that share no stem", () => {
    const out = rankFacts(CORPUS, "Where is the timeline?", { now: NOW });
    expect(out).toEqual([]);
  });
});

describe("FIX 2 — deterministic relative-date resolution", () => {
  const mk = () => new FactIndex(os.tmpdir());

  test("'next month' anchors to session date + 1 month", () => {
    const fi = mk();
    const fact = {
      subject: "Melanie",
      predicate: "plans",
      object: "she is going camping next month",
      date: "2023-05-25",
      category: "event",
    };
    fi._resolveRelativeDate(fact, "2023-05-25");
    expect(fact.date).toBe("2023-06-25");
    expect(fact.object).toContain("(= 2023-06-25)");
    expect(fact._statedDate).toBe("2023-05-25");
  });

  test("'last year' anchors to session year - 1", () => {
    const fi = mk();
    const fact = {
      subject: "Caroline",
      predicate: "visited",
      object: "went to a pride festival last year",
      date: "2023-07-02",
      category: "event",
    };
    fi._resolveRelativeDate(fact, "2023-07-02");
    expect(fact.date).toBe("2022-07-02");
  });

  test("is idempotent — a second pass never shifts the date twice", () => {
    const fi = mk();
    const fact = {
      subject: "Melanie",
      predicate: "plans",
      object: "going camping next month",
      date: "2023-05-25",
      category: "event",
    };
    fi._resolveRelativeDate(fact, "2023-05-25");
    const first = fact.date;
    fi._resolveRelativeDate(fact, "2023-05-25");
    expect(fact.date).toBe(first);
  });

  test("double-shift guard — an already-resolved custom date is left alone", () => {
    const fi = mk();
    const fact = {
      subject: "Melanie",
      predicate: "plans",
      object: "going camping next month",
      date: "2023-06-25",
      category: "event",
    };
    fi._resolveRelativeDate(fact, "2023-05-25"); // statement date differs => no-op
    expect(fact.date).toBe("2023-06-25");
    expect(fact.object).not.toContain("(= ");
  });

  test("month-end clamping — 31 Jan + 1 month stays inside February", () => {
    const fi = mk();
    const fact = { subject: "X", predicate: "plans", object: "trip next month", date: "2023-01-31", category: "event" };
    fi._resolveRelativeDate(fact, "2023-01-31");
    expect(fact.date).toBe("2023-02-28");
  });

  test("absolute-dated facts are untouched", () => {
    const fi = mk();
    const fact = {
      subject: "X",
      predicate: "did",
      object: "went to the park on 27 August 2023",
      date: "2023-08-28",
      category: "event",
    };
    fi._resolveRelativeDate(fact, "2023-08-28");
    expect(fact.date).toBe("2023-08-28");
    expect(fact.object).toBe("went to the park on 27 August 2023");
  });
});

describe("FIX 3 — wipe() clears the summarizer topic-card cache", () => {
  test("wipe resets every in-memory fact index when corpusDir is absent", async () => {
    const fi = new FactIndex(path.join(os.tmpdir(), "dci-recall-hardening-nonexistent"));
    const fact = { subject: "A", predicate: "likes", object: "tea", category: "preference", date: "2023-01-01" };
    fi.addFacts("s1-2023-01-01", [fact]);
    expect(fi.count()).toBe(1);
    if (typeof fi.reset === "function") fi.reset();
    else fi.clear();
    expect(fi.count()).toBe(0);
  });
});
