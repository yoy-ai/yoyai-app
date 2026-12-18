// P1 — multilingual BM25 + reciprocal rank fusion
const { BM25Index, tokenize, fold, rrfFuse } = require("../../email/email-bm25");

describe("email-bm25 tokenizer", () => {
  test("CJK produces bigrams and unigrams", () => {
    const t = tokenize("發票");
    expect(t).toContain("b:發票");
    expect(t).toContain("c:發");
  });

  test("latin words are accent-folded and lowercased", () => {
    expect(tokenize("Cotización")).toContain("w:cotizacion");
    expect(fold("Préstamo")).toBe("prestamo");
  });

  test("stopwords are dropped", () => {
    const t = tokenize("the invoice for the work");
    expect(t).toContain("w:invoice");
    expect(t).not.toContain("w:the");
  });
});

describe("email-bm25 index", () => {
  const build = () => {
    const idx = new BM25Index();
    idx.add("a", { subject: "Invoice 1234 March", people: "alice@x.com", body: "Please find the invoice." });
    idx.add("b", { subject: "會議安排", people: "bob@x.com", body: "明天開會討論合約。" });
    idx.add("c", { subject: "Lunch", people: "carol@x.com", body: "Lunch tomorrow?" });
    idx.build();
    return idx;
  };

  test("english query ranks the invoice mail first", () => {
    expect(build().search("invoice")[0].id).toBe("a");
  });

  test("chinese query hits a chinese document", () => {
    expect(build().search("合約")[0].id).toBe("b");
  });

  test("single CJK char matches inside a longer run", () => {
    // 「稅」 must find a doc that only contains 「稅金」
    const idx = new BM25Index();
    idx.add("t", { subject: "稅金通知", body: "" });
    idx.build();
    expect(idx.search("稅").map((r) => r.id)).toContain("t");
  });

  test("diagnostics report overlap honestly for absent terms", () => {
    const idx = build();
    expect(idx.searchDetailed("invoice").matchedRatio).toBe(1);
    expect(idx.searchDetailed("發票").matchedRatio).toBe(0);
    expect(idx.searchDetailed("發票").ranked.length).toBe(0);
  });

  test("add() is idempotent per doc id", () => {
    const idx = new BM25Index();
    expect(idx.add("x", { subject: "one" })).toBe(true);
    expect(idx.add("x", { subject: "one" })).toBe(false);
    expect(idx.size).toBe(1);
  });
});

describe("rrfFuse", () => {
  test("documents ranked by both retrievers win", () => {
    const fused = rrfFuse([
      { label: "bm25", ranked: [{ id: "a" }, { id: "b" }] },
      { label: "semantic", ranked: [{ id: "b" }, { id: "c" }] },
    ]);
    expect(fused[0].id).toBe("b");
    expect(fused[0].ranks).toEqual({ bm25: 2, semantic: 1 });
  });

  test("weights shift the winner", () => {
    const fused = rrfFuse([
      { label: "bm25", ranked: [{ id: "a" }], weight: 5 },
      { label: "semantic", ranked: [{ id: "b" }], weight: 1 },
    ]);
    expect(fused[0].id).toBe("a");
  });
});
