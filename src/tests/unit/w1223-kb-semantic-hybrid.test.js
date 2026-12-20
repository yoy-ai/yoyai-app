/**
 * [w1223-KB-SEMANTIC] Knowledge Base semantic lane — hybrid search pins.
 *
 * BEFORE: KnowledgeBase.query() was keyword-only (searchMode "fts"). The comment
 * in knowledge-base.js claimed DCI semantic.js handled vectors, but DCI indexes
 * conversations + lessons only — KB files were never embedded anywhere, so a
 * user's documents could only be found by literal token overlap.
 *
 * AFTER: knowledge-base-semantic.js adds a vector lane (embedding cache +
 * cosine). query() keeps FTS hits first and appends semantic-only hits.
 *
 * The embedder is stubbed (deterministic synonym table) — these tests pin the
 * PLUMBING (does the semantic lane actually run and merge), not the model.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { KnowledgeBase } = require("../../runtime/file-agent/knowledge-base.js");

const RECEIPT_TERMS = ["receipt", "invoice", "發票", "收據"];
const VENUE_TERMS = ["venue", "場地", "hall"];

/** Deterministic fake embedder: 3 buckets (receipt / venue / other). */
function stubEmbed(text) {
  const t = String(text || "").toLowerCase();
  const v = new Array(1024).fill(0);
  if (RECEIPT_TERMS.some((w) => t.includes(w))) v[0] = 1;
  if (VENUE_TERMS.some((w) => t.includes(w))) v[1] = 1;
  if (v[0] === 0 && v[1] === 0) v[2] = 1;
  return v;
}

function freshKb() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "w1223-kb-"));
  const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), "w1223-src-"));
  const kb = new KnowledgeBase();
  kb.init(dataDir);
  return { kb, dataDir, srcDir };
}

async function seed(kb, srcDir, name, text) {
  const f = path.join(srcDir, name);
  fs.writeFileSync(f, text);
  const rec = kb.prepareRecord(f);
  await kb.save({ ...rec, what_about: text.slice(0, 80), tags: ["w1223"], rawText: text });
  await kb._flushIndex();
  return f;
}

describe("w1223-KB-SEMANTIC: hybrid KB search", () => {
  beforeEach(() => {
    global.localEmbedder = { embed: async (t) => stubEmbed(t) };
  });
  afterEach(() => {
    delete global.localEmbedder;
  });

  it("semantic lane finds a doc with NO keyword overlap (searchMode: semantic)", async () => {
    const { kb, srcDir } = freshKb();
    await seed(kb, srcDir, "office-2026.md", "Quarterly 發票 records for the Hong Kong office");
    kb.semanticBackfill(10);
    await kb._semanticIndex.flush();

    const res = await kb.query("receipt");
    expect(res.results.map((r) => r.filename)).toContain("office-2026.md");
    expect(res.searchMode).toBe("semantic");
  });

  it("FTS hits stay first and semantic-only hits append (searchMode: hybrid)", async () => {
    const { kb, srcDir } = freshKb();
    await seed(kb, srcDir, "a-invoice.md", "invoice receipt ledger for March");
    await seed(kb, srcDir, "b-發票.md", "掃描嘅 發票 folder");
    kb.semanticBackfill(10);
    await kb._semanticIndex.flush();

    const res = await kb.query("invoice receipt");
    const names = res.results.map((r) => r.filename);
    expect(names).toContain("a-invoice.md");
    expect(names).toContain("b-發票.md");
    expect(names[0]).toBe("a-invoice.md"); // FTS hit ranks first
    expect(res.searchMode).toBe("hybrid");
  });

  it("fail-open: a broken embedder leaves the FTS result untouched", async () => {
    const { kb, srcDir } = freshKb();
    await seed(kb, srcDir, "a-invoice.md", "invoice receipt ledger for March");
    kb.semanticBackfill(10);
    await kb._semanticIndex.flush();

    global.localEmbedder = {
      embed: async () => {
        throw new Error("embedder offline");
      },
    };
    const res = await kb.query("invoice receipt");
    expect(res.results.map((r) => r.filename)).toContain("a-invoice.md");
    expect(res.searchMode).toBe("fts");
  });

  it("no vectors yet ⇒ behaves exactly like before (searchMode: fts)", async () => {
    const { kb, srcDir } = freshKb();
    await seed(kb, srcDir, "a-invoice.md", "invoice receipt ledger for March");
    const res = await kb.query("invoice receipt");
    expect(res.searchMode).toBe("fts");
  });

  it("vectors persist to disk and reload in a fresh instance", async () => {
    const { kb, dataDir, srcDir } = freshKb();
    await seed(kb, srcDir, "office-2026.md", "Quarterly 發票 records for the Hong Kong office");
    kb.semanticBackfill(10);
    await kb._semanticIndex.flush();

    const kb2 = new KnowledgeBase();
    kb2.init(dataDir);
    expect(kb2._semanticIndex.size()).toBeGreaterThan(0);
    const res = await kb2.query("receipt");
    expect(res.results.map((r) => r.filename)).toContain("office-2026.md");
  });
});
