/**
 * email-index-freshness.test.js — P2d: vector cache must not go stale.
 *
 * Why this file exists: the cache used to key vectors by email id alone. If an
 * archive JSON changed afterwards (body backfilled, attachment added, subject
 * corrected) the old embedding was reused forever — search kept ranking on text
 * that no longer existed, with no error anywhere. These tests pin the two
 * properties that matter: changed files re-embed, unchanged files do not.
 */
const fs = require("fs");
const path = require("path");
const os = require("os");

const { EmailSemantic } = require("../../email/email-semantic");
const { mockVec } = require("./helpers/mock-vec");

const silent = { info() {}, warn() {}, error() {} };

/** Embedder that records exactly which texts it was asked to embed. */
function countingEmbedder() {
  const seen = [];
  return {
    seen,
    async initialize() {},
    async embedBatch(texts) {
      for (const t of texts) seen.push(t);
      return texts.map(mockVec);
    },
  };
}

function fixture(n = 2) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "p2d-"));
  const archiveDir = path.join(tmp, "archive");
  const cacheDir = path.join(tmp, "cache");
  fs.mkdirSync(archiveDir, { recursive: true });
  fs.mkdirSync(cacheDir, { recursive: true });
  const files = [];
  for (let i = 0; i < n; i++) {
    const p = path.join(archiveDir, `m${i}.json`);
    fs.writeFileSync(
      p,
      JSON.stringify({
        id: `a${i}`,
        subject: `Subject number ${i}`,
        from: `sender${i}@example.com`,
        textBody: `body content for message ${i}`,
        date: "2026-10-11T09:00:00Z",
      }),
    );
    files.push(p);
  }
  return { archiveDir, cacheDir, files, tmp, intel: { _emailArchiveDir: archiveDir } };
}

function makeSem(intel, cacheDir, embedder) {
  const sem = new EmailSemantic({ intelligence: intel, log: silent });
  sem.setEmbedder(embedder);
  sem.setCacheDir(cacheDir);
  return sem;
}

describe("_listArchiveFiles fingerprints", () => {
  test("exposes mtime+size fingerprint and sorts newest first", async () => {
    const { intel, files } = fixture(3);
    const sem = makeSem(intel, null, countingEmbedder());
    // Make m0 clearly the oldest and m2 the newest.
    fs.utimesSync(files[0], new Date("2026-01-01"), new Date("2026-01-01"));
    fs.utimesSync(files[1], new Date("2026-02-01"), new Date("2026-02-01"));
    fs.utimesSync(files[2], new Date("2026-03-01"), new Date("2026-03-01"));

    const list = sem._listArchiveFiles();
    expect(list).toHaveLength(3);
    for (const f of list) {
      expect(typeof f.fp).toBe("string");
      expect(f.fp).toMatch(/^\d+:\d+$/);
    }
    expect(path.basename(list[0].file)).toBe("m2.json");
    expect(path.basename(list[2].file)).toBe("m0.json");
  });
});

describe("incremental embedding", () => {
  test("second build re-embeds nothing when the archive is unchanged", async () => {
    const { intel, cacheDir } = fixture(2);

    const first = countingEmbedder();
    await makeSem(intel, cacheDir, first)._ensureIndex();
    expect(first.seen).toHaveLength(2);

    const second = countingEmbedder();
    const sem2 = makeSem(intel, cacheDir, second);
    await sem2._ensureIndex();

    expect(second.seen).toHaveLength(0); // pure cache hit
    expect(sem2._vectors.size).toBe(2);
  });

  test("a changed email re-embeds; untouched emails stay cached", async () => {
    const { intel, cacheDir, files } = fixture(2);

    const first = countingEmbedder();
    await makeSem(intel, cacheDir, first)._ensureIndex();
    expect(first.seen).toHaveLength(2);

    // Rewrite m0 with a materially different body and a distinct mtime.
    fs.writeFileSync(
      files[0],
      JSON.stringify({
        id: "a0",
        subject: "Subject number 0 REVISED",
        from: "sender0@example.com",
        textBody: "completely different words about scaffolding permits",
        date: "2026-10-11T09:00:00Z",
      }),
    );
    fs.utimesSync(files[0], new Date("2026-06-01"), new Date("2026-06-01"));

    const second = countingEmbedder();
    const sem2 = makeSem(intel, cacheDir, second);
    await sem2._ensureIndex();

    // Exactly the changed email is re-embedded — not both, not none.
    expect(second.seen).toHaveLength(1);
    expect(String(second.seen[0])).toMatch(/scaffolding permits/);
    expect(sem2._vectors.size).toBe(2);
  });

  test("old cache format (v2) is ignored rather than trusted", async () => {
    const { intel, cacheDir } = fixture(1);
    fs.writeFileSync(
      path.join(cacheDir, "email-vectors.json"),
      JSON.stringify({ v: 2, vecs: { a0: new Array(16).fill(0.25) } }),
    );

    const emb = countingEmbedder();
    const sem = makeSem(intel, cacheDir, emb);
    await sem._ensureIndex();

    // v2 entries carry no fingerprint, so they must not be reused.
    expect(emb.seen).toHaveLength(1);
  });
});

describe("orphan pruning", () => {
  test("vectors for emails deleted from disk are pruned and persisted", async () => {
    const { intel, cacheDir, files } = fixture(3);

    await makeSem(intel, cacheDir, countingEmbedder())._ensureIndex();

    fs.unlinkSync(files[2]); // remove one email from the archive

    const sem2 = makeSem(intel, cacheDir, countingEmbedder());
    await sem2._ensureIndex();

    expect(sem2._vectors.size).toBe(2);
    const onDisk = JSON.parse(fs.readFileSync(path.join(cacheDir, "email-vectors.json"), "utf-8"));
    expect(Object.keys(onDisk.entries)).toHaveLength(2);
    expect(Object.keys(onDisk.entries).some((k) => k.includes("a2"))).toBe(false);
  });

  test("pruning is skipped when the scan was truncated by the cap", async () => {
    const { intel, cacheDir } = fixture(2);
    await makeSem(intel, cacheDir, countingEmbedder())._ensureIndex();

    const sem2 = makeSem(intel, cacheDir, countingEmbedder());
    // Simulate an archive larger than MAX_EMBED_EMAILS: the scan cannot see
    // every email, so deleting "unseen" vectors would be data loss.
    const fake = [];
    for (let i = 0; i < 3000; i++) fake.push({ file: `/nonexistent/f${i}.json`, account: null, mtimeMs: 1, fp: "1:1" });
    sem2._listArchiveFiles = () => fake;

    await sem2._ensureIndex();

    // Nothing was pruned even though none of the real emails appeared in the scan.
    expect(sem2._vectors.size).toBe(2);
  });
});
