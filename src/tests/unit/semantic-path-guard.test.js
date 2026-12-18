/**
 * Semantic index safety guards (2026-10-22) — two ways DCI memory used to be
 * destroyed or silently emptied.
 *
 * WHY THIS FILE EXISTS (both bugs were hit for real, not imagined)
 * ---------------------------------------------------------------
 * 1) SILENT EMPTY INDEX. `_doInit` only ever honoured `opts.vectorsPath` and
 *    otherwise fell back to CWD-relative "./vectors". Callers that passed a
 *    natural name (`dataDir` / `profileDir`) were silently ignored, so a
 *    BRAND-NEW EMPTY table was created at ./vectors with zero errors while the
 *    caller believed the real index had loaded. Observed during the AME m4
 *    study: a probe run from the repo root created and then mutated
 *    `source/vectors/`, and every semantic query returned 0 hits against a
 *    table that "existed".
 *
 * 2) DESTRUCTIVE MIGRATION. When the stored vector dimension differs from
 *    EMBEDDING_DIM, `_doInit` calls `db.dropTable()` and rebuilds empty — a
 *    deferred rebuild that only runs once an API key is set. If that rebuild
 *    never happens the rows are simply GONE. At the time of writing the live
 *    profile holds dci_lessons=4,732 rows, so an accidental 1536D→1024D pass
 *    would have deleted the entire learned memory corpus.
 *
 * The guards make both fail LOUD or fail CLOSED:
 *   - dataDir / profileDir are honoured; a bare fallback logs a loud warning
 *   - dropping a NON-EMPTY table requires explicit { allowDimensionMigration }
 *   - a refusal disables semantic search (grep still works) and preserves rows.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const lancedb = require("@lancedb/lancedb");
const { DCISemantic } = require("../../memory-dci-pure/semantic");

const TABLE = "dci_conversations";
const EMBEDDING_DIM = 1024;

function tmpDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), "sguard-" + tag + "-"));
}

/** Seed a table at an OLD dimension holding real rows. */
async function seedLegacyIndex(dir, dim, count) {
  const db = await lancedb.connect(dir);
  const rows = Array.from({ length: count }, (_, i) => ({
    vector: new Array(dim).fill(0.01 * (i + 1)),
    sessionId: "real-" + i,
    date: "2026-10-20",
    turnIndex: i,
    preview: "REAL ROW " + i,
  }));
  await db.createTable(TABLE, lancedb.makeArrowTable(rows, { vectorStoreType: "cosine" }));
  return db;
}

describe("Semantic index guards — never silently empty, never silently wipe", () => {
  test("refuses to drop a NON-EMPTY table on dimension mismatch", async () => {
    const dir = tmpDir("refuse");
    const db = await seedLegacyIndex(dir, 1536, 3);

    const s = new DCISemantic();
    await s.init({ vectorsPath: dir });

    expect(s._migrationRefused).toBe(true);
    expect(s._migrationRefusedReason).toMatch(/Refusing destructive schema migration/);
    // Refusal must DISABLE the index rather than proceed — grep fallback only.
    expect(s._ready).toBe(false);

    // …and the rows must still be there, at their original dimension.
    const table = await db.openTable(TABLE);
    expect(await table.countRows()).toBe(3);
    const schema = await table.schema();
    const vecField = schema.fields.find((f) => f.name === "vector");
    expect(vecField.type.listSize).toBe(1536);
  });

  test("migrates when the caller explicitly opts in", async () => {
    const dir = tmpDir("optin");
    const db = await seedLegacyIndex(dir, 1536, 3);

    const s = new DCISemantic();
    await s.init({ vectorsPath: dir, allowDimensionMigration: true });

    expect(s._migrationRefused).toBe(false);
    const table = await db.openTable(TABLE);
    const schema = await table.schema();
    const vecField = schema.fields.find((f) => f.name === "vector");
    expect(vecField.type.listSize).toBe(EMBEDDING_DIM);
  });

  test("honours opts.dataDir instead of falling back to ./vectors", async () => {
    const dir = tmpDir("datadir");
    const s = new DCISemantic();
    await s.init({ dataDir: dir });

    expect(s._vectorsPath).toBe(path.resolve(dir, "vectors"));
    expect(fs.existsSync(path.join(dir, "vectors"))).toBe(true);
  });

  test("honours opts.profileDir and shouts when it has to fall back", async () => {
    const dir = tmpDir("profiledir");
    const s = new DCISemantic();
    await s.init({ profileDir: dir });
    expect(s._vectorsPath).toBe(path.resolve(dir, "vectors"));

    // Bare init() still works for back-compat, but must be VISIBLE. The fallback
    // is CWD-relative by design, so run it in a throwaway cwd — otherwise the
    // test itself drops a vectors/ directory into the repo.
    const warns = [];
    const bare = new DCISemantic();
    bare._log = { info() {}, debug() {}, warn: (m) => warns.push(m), error() {}, success() {} };

    const elsewhere = tmpDir("cwd");
    const cwd = process.cwd();
    process.chdir(elsewhere);
    try {
      await bare.init({});
    } finally {
      process.chdir(cwd);
    }

    expect(bare._vectorsPath).toBe("./vectors");
    expect(warns.join(" ")).toMatch(/CREATES A NEW EMPTY INDEX/);
  });
});
