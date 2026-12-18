"use strict";

const { HybridSearch } = require("../../memory-dci-pure/hybrid-search");

describe("HybridSearch", () => {
  test("keeps the strongest representative preview and date without mutating engine hits", async () => {
    const semanticHit = {
      session_id: "s1",
      date: "2026-01-01",
      preview: "semantic preview",
    };
    const grepHit = {
      session_id: "s1",
      date: "2026-02-01",
      preview: "a richer exact-token preview",
    };
    const hs = new HybridSearch({
      semantic: { isReady: () => true, search: async () => [semanticHit] },
      store: { search: async () => [grepHit] },
    });

    const out = await hs.search("query", { maxResults: 5 });

    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      session_id: "s1",
      date: "2026-02-01",
      preview: "a richer exact-token preview",
      source: "hybrid(semantic+grep)",
    });
    expect(semanticHit).toEqual({ session_id: "s1", date: "2026-01-01", preview: "semantic preview" });
  });

  test("does not let a weak lexical-only hit outrank a semantically relevant result solely because grep is first", async () => {
    const hs = new HybridSearch({
      semantic: {
        isReady: () => true,
        search: async () => [
          { session_id: "semantic", date: "2026-01-01", preview: "meaningful result" },
          { session_id: "shared", date: "2026-01-01", preview: "shared result" },
        ],
      },
      store: {
        search: async () => [
          { session_id: "lexical", date: "2026-01-01", preview: "exact token only" },
          { session_id: "shared", date: "2026-01-01", preview: "shared result" },
        ],
      },
    });

    const out = await hs.search("query", { maxResults: 3 });

    expect(out[0].session_id).toBe("shared");
    expect(out.findIndex((r) => r.session_id === "semantic")).toBeLessThan(
      out.findIndex((r) => r.session_id === "lexical"),
    );
  });

  // [T2-AK clause 2] semantic lane is non-skippable for cold children, and any
  // real skip is a logged + counted degraded retrieval — never a silent [].
  async function withCapturedWarns(fn) {
    const orig = console.warn;
    const lines = [];
    console.warn = (...a) => lines.push(String(a[0] || ""));
    try {
      const result = await fn();
      return { result, warns: lines };
    } finally {
      console.warn = orig;
    }
  }

  test("cold semantic child (isReady=false) is STILL attempted — search() lazily wakes it", async () => {
    let attempted = 0;
    const hs = new HybridSearch({
      semantic: {
        isReady: () => false, // cold/spun-down child — NOT unavailable
        search: async () => {
          attempted++;
          return [{ session_id: "cold-hit", date: "2026-01-01", preview: "meaning only grep can never find" }];
        },
      },
      store: { search: async () => [] },
    });
    const { result, warns } = await withCapturedWarns(() => hs.search("abstract question", { maxResults: 5 }));
    expect(attempted).toBe(1); // the lane ran despite isReady() === false
    expect(result.map((r) => r.session_id)).toContain("cold-hit"); // evidence surfaced
    expect(result[0].source).toBe("semantic");
    expect(hs.degradedRetrievals).toBe(0); // it worked — not degraded
    expect(warns.join("\n")).not.toContain("DEGRADED-RETRIEVAL");
  });

  test("semantic engine error -> DEGRADED-RETRIEVAL warn + counter; grep-only still answers", async () => {
    const hs = new HybridSearch({
      semantic: {
        isReady: () => true,
        search: async () => {
          throw new Error("embedder exploded");
        },
      },
      store: { search: async () => [{ session_id: "lex", date: "2026-01-01", preview: "exact token" }] },
    });
    const { result, warns } = await withCapturedWarns(() => hs.search("query", { maxResults: 5 }));
    expect(hs.degradedRetrievals).toBe(1);
    expect(warns.join("\n")).toContain("DEGRADED-RETRIEVAL");
    expect(warns.join("\n")).toContain("embedder exploded");
    expect(result.map((r) => r.session_id)).toEqual(["lex"]); // grep still answered
  });

  test("no semantic instance at all -> DEGRADED-RETRIEVAL warn + counter (never silent)", async () => {
    const hs = new HybridSearch({ semantic: null, store: { search: async () => [] } });
    const { result, warns } = await withCapturedWarns(() => hs.search("query", { maxResults: 5 }));
    expect(hs.degradedRetrievals).toBe(1);
    expect(result).toEqual([]);
    expect(warns.join("\n")).toContain("DEGRADED-RETRIEVAL");
    expect(warns.join("\n")).toContain("no semantic instance");
  });

  test("wedged semantic lane is bounded: budget expiry -> degraded count, lexical answers, no hang", async () => {
    const hs = new HybridSearch({
      semantic: {
        isReady: () => true,
        search: () => new Promise(() => {}), // never settles — worst-case wedge
      },
      store: { search: async () => [{ session_id: "lex", date: "2026-01-01", preview: "exact token" }] },
      semanticLaneBudgetMs: 50, // per-instance override — no module reload needed
    });
    const { result, warns } = await withCapturedWarns(() => hs.search("query", { maxResults: 5 }));
    expect(hs.degradedRetrievals).toBe(1); // budget expiry counted as degraded
    expect(result.map((r) => r.session_id)).toEqual(["lex"]); // bounded: lexical answered
    expect(warns.join("\n")).toContain("DEGRADED-RETRIEVAL");
    expect(warns.join("\n")).toContain("budget");
  }, 15000);
});
