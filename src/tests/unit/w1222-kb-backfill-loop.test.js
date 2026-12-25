/**
 * [w1222-KB-BACKFILL-LOOP] Knowledge Base semantic lane — continuous background backfill pins.
 *
 * BEFORE: _initSemanticLane() fired ONE semanticBackfill(100) 20 s after boot.
 * On David's 47,310-record KB only 2,329 records held a vector (4.9%): the
 * remaining 45k would need ~450 restarts to ever be covered, and every call
 * re-scanned the index from the top (reading record JSON for records that
 * already had a vector).
 *
 * AFTER: a continuous, resumable background sweep (cursor + has() skip, 50
 * records per round, waits for the embedder to drain the queue) keeps going
 * until nothing is missing; the vector cache write is throttled (30 s floor,
 * it is rewritten wholesale) and swapped in atomically.
 *
 * The embedder is stubbed — these pins test the PLUMBING, not the model.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { KnowledgeBase } = require("../../runtime/file-agent/knowledge-base.js");

let embedCalls = 0;

/** Deterministic 1024-dim fake vector. */
function stubVector() {
  const v = new Array(1024).fill(0);
  v[0] = 1;
  return v;
}

function freshKb() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "w1222-kb-"));
  const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), "w1222-src-"));
  const kb = new KnowledgeBase();
  kb.init(dataDir);
  return { kb, dataDir, srcDir };
}

async function seed(kb, srcDir, name, text) {
  const f = path.join(srcDir, name);
  fs.writeFileSync(f, text);
  const rec = kb.prepareRecord(f);
  await kb.save({ ...rec, what_about: text.slice(0, 80), tags: ["w1222"], rawText: text });
  await kb._flushIndex();
  return f;
}

describe("w1222-KB-BACKFILL-LOOP: continuous KB semantic backfill", () => {
  beforeEach(() => {
    embedCalls = 0;
    // No vectors yet: save() queues every record but the embedder returns null,
    // which is exactly the state of records written before the semantic lane.
    global.localEmbedder = { embed: async () => null };
  });
  afterEach(() => {
    delete global.localEmbedder;
  });

  it("semanticBackfill resumes from its cursor and never re-embeds a stored record", async () => {
    const { kb, srcDir } = freshKb();
    for (let i = 0; i < 5; i++) await seed(kb, srcDir, `d-${i}.md`, `invoice number ${i}`);
    await kb._semanticIndex.flush();
    expect(kb._semanticIndex.size()).toBe(0); // embedder returned null → nothing stored

    global.localEmbedder = {
      embed: async () => {
        embedCalls += 1;
        return stubVector();
      },
    };

    expect(kb.semanticBackfill(2)).toBe(2);
    await kb._semanticIndex.flush();
    expect(kb._semanticIndex.size()).toBe(2);

    // Second call picks up where the cursor stopped — the first two are skipped
    // by has() without re-queuing (or re-embedding) them.
    expect(kb.semanticBackfill(10)).toBe(3);
    await kb._semanticIndex.flush();
    expect(kb._semanticIndex.size()).toBe(5);
    expect(embedCalls).toBe(5); // 5 records embedded, 0 re-embeds
  });

  it("has() reports whether a record already holds a vector", async () => {
    const { kb, srcDir } = freshKb();
    await seed(kb, srcDir, "only.md", "invoice ledger");
    await kb._semanticIndex.flush();
    const id = Object.keys(kb._index)[0];
    expect(typeof kb._semanticIndex.has).toBe("function");
    expect(kb._semanticIndex.has(id)).toBe(false);

    global.localEmbedder = { embed: async () => stubVector() };
    kb.semanticBackfill(10);
    await kb._semanticIndex.flush();
    expect(kb._semanticIndex.has(id)).toBe(true);
  });

  it("the background loop keeps sweeping past one round until nothing is missing", async () => {
    const { kb, srcDir } = freshKb();
    for (let i = 0; i < 6; i++) await seed(kb, srcDir, `doc-${i}.md`, `invoice ${i}`);
    await kb._semanticIndex.flush();
    expect(kb._semanticIndex.size()).toBe(0);

    global.localEmbedder = { embed: async () => stubVector() };
    kb._startSemanticBackfillLoop();
    expect(typeof kb._semanticBackfillTick).toBe("function");

    for (let i = 0; i < 8 && !kb._semanticBackfillDone; i++) {
      kb._semanticBackfillTick();
      await kb._semanticIndex.flush();
    }
    expect(kb._semanticIndex.size()).toBe(6);
    expect(kb._semanticBackfillDone).toBe(true);
    expect(kb._semanticBackfillTimer).toBeFalsy(); // loop stops once nothing is missing
  });

  it("semanticBackfillStatus reports total / vectors / missing", async () => {
    const { kb, srcDir } = freshKb();
    for (let i = 0; i < 3; i++) await seed(kb, srcDir, `s-${i}.md`, `invoice ${i}`);
    await kb._semanticIndex.flush();
    expect(kb.semanticBackfillStatus()).toMatchObject({ total: 3, vectors: 0, missing: 3 });

    global.localEmbedder = { embed: async () => stubVector() };
    kb.semanticBackfill(10);
    await kb._semanticIndex.flush();
    expect(kb.semanticBackfillStatus()).toMatchObject({ total: 3, vectors: 3, missing: 0 });
  });

  it("persists the vector cache atomically — no .tmp file is left behind", async () => {
    const { kb, srcDir } = freshKb();
    await seed(kb, srcDir, "atomic.md", "invoice atomic write");
    await kb._semanticIndex.flush();

    global.localEmbedder = { embed: async () => stubVector() };
    kb.semanticBackfill(10);
    await kb._semanticIndex.flush();

    const vectorsPath = path.join(path.dirname(kb._indexPath), "vectors.json");
    expect(fs.existsSync(vectorsPath)).toBe(true);
    expect(fs.existsSync(vectorsPath + ".tmp")).toBe(false);
    const saved = JSON.parse(fs.readFileSync(vectorsPath, "utf8"));
    expect(Object.keys(saved).length).toBe(1);
  });
});
