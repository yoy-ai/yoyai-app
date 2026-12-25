/**
 * stopword-grep-terms.test.js — pins the 2026-12-21 memory_search speed fix.
 *
 * Measured on GraceRoy's 29 MB / 691-file corpus:
 *   prompt-sized query (37 terms)  -> 66.1 MB / 41,664 rg lines / 512 ms
 *   same query minus stop words    -> 37.7 MB / 14,419 rg lines / 155 ms
 * The stream Node must parse is what blows the 10 s rg deadline under
 * event-loop contention (live MEM:SLOW grep_at=14997 ms -> O(corpus) fallback).
 */
// test/expect are provided by the vitest runner (house style — see r63 pins)
const { dropStopWords, keepWords, extractWords } = require("../../runtime/sdk/multilingual-tokenizer.js");

describe("dropStopWords — shared search-term filter", () => {
  it("removes English function words but keeps meaning-bearing terms", () => {
    const terms = keepWords(extractWords("we need to make YOY faster in response time and the search"), 2);
    const kept = dropStopWords(terms);
    expect(kept).toContain("faster");
    expect(kept).toContain("response");
    expect(kept).toContain("search");
    expect(kept).not.toContain("the");
    expect(kept).not.toContain("and");
    expect(kept).not.toContain("we");
  });

  it("never drops CJK terms — a 2-char CJK word already carries meaning", () => {
    expect(dropStopWords(["天氣", "速度"])).toEqual(["天氣", "速度"]);
  });

  it("is safe on empty / nullish input", () => {
    expect(dropStopWords([])).toEqual([]);
    expect(dropStopWords(null)).toEqual([]);
  });

  it("a query made ONLY of stop words yields [] so the caller can fall back", () => {
    const terms = keepWords(extractWords("what did we do"), 2);
    expect(terms.length).toBeGreaterThan(0);
    expect(dropStopWords(terms)).toEqual([]);
  });
});

describe("store.grep term selection — fallback contract", () => {
  const fs = require("fs");
  const path = require("path");
  const src = fs.readFileSync(path.join(__dirname, "../../memory-dci-pure/store.js"), "utf8");

  it("applies dropStopWords to the query terms", () => {
    expect(src).toMatch(/dropStopWords\(rawTerms\)/);
  });

  it("falls back to the unfiltered list when every term was a stop word", () => {
    // Degrading to zero terms would turn a natural-language query into
    // "No conversations found" — the fallback is the contract.
    expect(src).toMatch(/filteredTerms\.length > 0 \? filteredTerms : rawTerms/);
  });
});
