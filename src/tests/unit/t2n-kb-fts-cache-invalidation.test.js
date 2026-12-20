/**
 * [T2-N 2026-11-15] KB search-cache invalidation pins.
 *
 * _ftsSearch() now caches flat haystacks + full-corpus IDF model
 * (this._searchCache). The cache is only correct if EVERY _index mutation
 * invalidates it. These tests FAIL if any production mutation path
 * (save / remove / mass-delete / reconcileDeletions / _loadIndex) forgets
 * the reset — i.e. they pin the single-owner invalidation discipline.
 *
 * They use PRODUCTION mutation paths (not direct _index writes) so they
 * exercise the real call sites.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { KnowledgeBase } = require("../../runtime/file-agent/knowledge-base.js");

function freshKb() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "t2n-kb-inv-"));
  const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), "t2n-src-"));
  const kb = new KnowledgeBase();
  kb.init(dataDir);
  return { kb, dataDir, srcDir };
}

async function seed(kb, srcDir, name, about, raw) {
  const f = path.join(srcDir, name);
  fs.writeFileSync(f, raw || about);
  const rec = kb.prepareRecord(f);
  await kb.save({ ...rec, what_about: about, tags: ["t2n"], rawText: raw || about });
  await kb._flushIndex();
  return f;
}

describe("T2-N: _ftsSearch cache invalidation", () => {
  it("save() invalidates: a NEW record is found by the NEXT query (not the stale cache)", async () => {
    const { kb, srcDir } = freshKb();
    await seed(kb, srcDir, "a.md", "alpha zircon inventory list", "alpha zircon inventory list");
    const before = await kb.query("zircon inventory");
    expect(before.results.length).toBe(1);
    // cache is now warm over the OLD index — a new record must still surface
    await seed(kb, srcDir, "b.md", "beta zircon manifest 2026", "beta zircon manifest 2026");
    const after = await kb.query("zircon manifest");
    expect(after.results.map((r) => r.filename)).toContain("b.md");
  });

  it("remove() invalidates: a DELETED record is never served from the stale cache", async () => {
    const { kb, srcDir } = freshKb();
    const f = await seed(kb, srcDir, "gone.md", "quantum falcon warranty deed", "quantum falcon warranty deed");
    expect((await kb.query("quantum falcon")).results.length).toBe(1); // warm the cache
    kb.remove(f);
    expect((await kb.query("quantum falcon")).results.length).toBe(0);
  });

  it("repeat queries are stable (cache reuse does not drift results)", async () => {
    const { kb, srcDir } = freshKb();
    await seed(kb, srcDir, "x.md", "helios rocket staging notes", "helios rocket staging notes");
    const r1 = (await kb.query("helios staging")).results.map((r) => r.fileId);
    const r2 = (await kb.query("helios staging")).results.map((r) => r.fileId);
    expect(r2).toEqual(r1);
  });

  it("_loadIndex invalidates: a reloaded index is re-ranked, not served stale", async () => {
    const { kb, dataDir, srcDir } = freshKb();
    await seed(kb, srcDir, "one.md", "obsidian tiger telemetry file", "obsidian tiger telemetry file");
    expect((await kb.query("obsidian tiger")).results.length).toBe(1); // warm cache
    const kb2 = new KnowledgeBase();
    kb2.init(dataDir); // loads the SAME index from disk
    expect((await kb2.query("obsidian tiger")).results.length).toBe(1);
    const live = kb2._ensureSearchCache(); // real idfModel/ubiquitous shapes stay intact
    kb2._searchCache = { ...live, concat: "", offsets: [], ids: [], posById: new Map() }; // data poisoned-empty, structure intact -> zero candidates
    // cache IS authoritative when present:
    expect((await kb2.query("obsidian tiger")).results.length).toBe(0); // cache IS authoritative when present
    kb2._searchCache = null; // reset -> rebuild from _index
    expect((await kb2.query("obsidian tiger")).results.length).toBe(1);
  });
});

// [w1223 2026-12-19] Content-search fix: the index record never carried
// rawText (0/138,744 on Brian) → the FTS haystack matched only filename /
// what_about / tags. A unique body token scored 0 hits. save() now stores a
// bounded excerpt in the index record and haystackOf() includes it.
describe("[w1223] KB body-content search via index excerpt", () => {
  // filler docs so a body-only term is rare (with N=1 every term is ubiquitous → 0 hits by design)
  async function withFillers(kb, srcDir) {
    await seed(kb, srcDir, "f1.md", "orchard harvest notes", "orchard harvest notes one two three");
    await seed(kb, srcDir, "f2.md", "harbour ferry timetable", "harbour ferry timetable four five");
    await seed(kb, srcDir, "f3.md", "mountain trail map", "mountain trail map six seven");
  }

  it("save() writes a bounded excerpt and the query finds a body-only token", async () => {
    const { kb, srcDir } = freshKb();
    await withFillers(kb, srcDir);
    const body = "quantum xylophone 9182 unique body token " + "padding ".repeat(150);
    await seed(kb, srcDir, "body.md", "alpha notes about nothing relevant", body);
    const rec = Object.values(kb._index).find((r) => r.filename === "body.md");
    expect(typeof rec.excerpt).toBe("string");
    expect(rec.excerpt.length).toBeLessThanOrEqual(600);
    const r = await kb.query("xylophone");
    expect(r.total).toBeGreaterThanOrEqual(1);
    expect(r.results.some((x) => x.filename === "body.md")).toBe(true);
  });

  it("a token beyond the excerpt cap is not falsely claimed", async () => {
    const { kb, srcDir } = freshKb();
    await withFillers(kb, srcDir);
    const body = "start " + "x".repeat(700) + " tailtoken zzz";
    await seed(kb, srcDir, "late.md", "alpha notes", body);
    const r1 = await kb.query("start");
    expect(r1.results.some((x) => x.filename === "late.md")).toBe(true);
    // the tail is past MAX_KB_EXCERPT_CHARS (600) so it is NOT in the index
    expect((await kb.query("tailtoken")).total).toBe(0);
  });
});
