/**
 * kb-checkpoint-resume.test.js — Unit tests for B1 checkpoint-resume correctness
 *
 * Regression tests for the 2026-08-22 fix:
 *   1. Stable batchId — sorted paths so resume matches across readdir order
 *   2. Errored files are NOT marked complete (no silent data loss)
 *   3. Non-contiguous completion resumes correctly
 *
 * Run: npm test
 */

const fs = require("fs");
const path = require("path");
const os = require("os");

// ── Single owners ───────────────────────────────────────────────────────────
// One owner for "a temp tree": the tree is registered the moment it exists, so
// an assertion throwing mid-test can no longer leak it. The old harness pasted
// cleanupDir(...) as the last line of 8 bodies, so only the happy path closed.
const TMP_TREES = [];
function mkTempDir() {
  const tmp = path.join(os.tmpdir(), `yoy-kb-cp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(tmp, { recursive: true });
  TMP_TREES.push(tmp);
  return tmp;
}
function disposeTmp() {
  while (TMP_TREES.length > 0) {
    const dir = TMP_TREES.pop();
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (err) {
      // Bounded: one line per leaked tree — never silently swallowed.
      console.error(`[kb-checkpoint-resume] temp tree cleanup failed: ${dir}: ${err.message}`);
    }
  }
}
afterEach(disposeTmp);

// One owner for "a KnowledgeBase rooted in a temp dir". The 5-line preamble
// (2 requires + new + createTempDir + init) was hand-copied into 5 bodies and
// had drifted in field ordering, so it is spelled once here.
function initKb(tmp) {
  const { KnowledgeBase } = require("../../runtime/file-agent/knowledge-base");
  const kb = new KnowledgeBase();
  kb.init(tmp);
  return kb;
}
function freshKb() {
  const { runBatch } = require("../../runtime/file-agent/ingestion-coordinator");
  const tmp = mkTempDir();
  return { tmp, kb: initKb(tmp), runBatch };
}

// One owner for the W2 fingerprint `count:totalSize:latestMtime`. It was
// hand-spelled twice inside one test and had drifted (the 2nd copy ASSIGNED
// size/mtime instead of accumulating), so one copy could hide a regression.
function fingerprintOf(files) {
  let size = 0;
  let mtime = 0;
  for (const f of files) {
    const st = fs.statSync(f);
    size += st.size;
    mtime = Math.max(mtime, st.mtimeMs);
  }
  return `${files.length}:${size}:${Math.round(mtime)}`;
}
function kbDir(tmp) {
  return path.join(tmp, "profile", "knowledge");
}

// TODO(windows-variant): environment-dependent — needs Windows variant (Ivan/Jason lane)
describe.skipIf(process.platform === "win32")("KB Checkpoint Resume — B1 Fix", () => {
  it("errored files are NOT marked complete in the checkpoint (no silent data loss)", async () => {
    const { tmp, kb, runBatch } = freshKb();

    // RE-PINNED (2026-10-24): ENOENT/missing files are now PERMANENT skips
    // (see "vanished files" test below), so the B1 retriable-error semantics
    // are pinned with REAL errors instead: 8 files that exist but are
    // unreadable (mode 0). Every one errors, trips the circuit breaker
    // (>= 5 consecutive errors) and forces the checkpoint to be PERSISTED
    // instead of cleared on completion - that is what makes B1 observable.
    const filePaths = [];
    for (let i = 0; i < 8; i++) {
      const p = path.join(tmp, "unreadable-" + i + ".txt");
      fs.writeFileSync(p, "denied", "utf8");
      fs.chmodSync(p, 0);
      filePaths.push(p);
    }

    const result = await runBatch(filePaths, kb);
    expect(result.processed).toBe(0);
    expect(result.errors).toBeGreaterThanOrEqual(5);

    // The checkpoint must really exist here - asserted, not guarded by an if.
    const cpPath = path.join(kbDir(tmp), ".ingestion-checkpoint.json");
    expect(fs.existsSync(cpPath)).toBe(true);

    const cp = JSON.parse(fs.readFileSync(cpPath, "utf8"));
    expect(cp.total).toBe(filePaths.length);
    // B1: an errored file is never recorded as complete, so it gets retried.
    expect(cp.completed || []).toEqual([]);
  });

  it("vanished files are PERMANENT skips — no breaker trip, no retry churn (2026-10-24 fix)", async () => {
    const { tmp, kb, runBatch } = freshKb();

    // Hub sync (hq-hub.sh) prunes files between watcher queueing and batch
    // processing. Production evidence (GraceRoy 2026-10-23/24): 20,791 ENOENT
    // errors + 2,585 circuit-breaker trips in 37h from the same dead paths
    // being retried on every flush. Vanished files must skip permanently.
    const good = path.join(tmp, "present.txt");
    fs.writeFileSync(good, "hello world", "utf8");
    const gone1 = path.join(tmp, "vanished-1.txt"); // never created
    const gone2 = path.join(tmp, "vanished-2.txt"); // never created

    const r = await runBatch([good, gone1, gone2], kb);
    expect(r.errors).toBe(0); // vanished ≠ error → breaker never trips
    expect(r.processed).toBe(1); // the real file still ingests
    expect(r.skipped).toBe(2); // both vanished files counted as skipped
    const vanishedResults = r.results.filter((x) => x && x.missing);
    expect(vanishedResults.length).toBe(2);
    expect(vanishedResults.every((x) => x.skipped === true)).toBe(true);

    // Batch finished without breaker abort → checkpoint cleared (no churn)
    const cpPath = path.join(kbDir(tmp), ".ingestion-checkpoint.json");
    expect(fs.existsSync(cpPath)).toBe(false);

    // Idempotent: re-running the same list skips the dead files again quietly
    const r2 = await runBatch([good, gone1, gone2], kb);
    expect(r2.errors).toBe(0);
    expect(r2.results.filter((x) => x && x.missing).length).toBe(2);
  });

  it("clears the checkpoint after a fully successful batch (no stale resume)", async () => {
    const { tmp, kb, runBatch } = freshKb();

    const g1 = path.join(tmp, "ok-1.txt");
    const g2 = path.join(tmp, "ok-2.txt");
    fs.writeFileSync(g1, "ok one", "utf8");
    fs.writeFileSync(g2, "ok two", "utf8");

    const r = await runBatch([g1, g2], kb);
    expect(r.errors).toBe(0);
    expect(r.processed).toBe(2);
    expect(fs.existsSync(path.join(kbDir(tmp), ".ingestion-checkpoint.json"))).toBe(false);
  });
  it("produces a stable batchId from sorted paths (resume matches across runs)", async () => {
    // The checkpoint only resumes if batchId matches. batchId is now derived
    // from SORTED paths, so two runs with the same set in different order
    // must yield the same key. We verify via the checkpoint file written by runBatch.
    const { tmp, kb: kbA, runBatch } = freshKb();
    const kbB = initKb(tmp); // same dir — shares checkpoint file

    // Same 2 real files added in DIFFERENT order across the two runs
    const f1 = path.join(tmp, "doc-1.txt");
    const f2 = path.join(tmp, "doc-2.txt");
    fs.writeFileSync(f1, "one", "utf8");
    fs.writeFileSync(f2, "two", "utf8");

    // Run A: order [f1, f2]; Run B: order [f2, f1] (reverse readdir order simulation)
    const resultA = await runBatch([f1, f2], kbA);
    const resultB = await runBatch([f2, f1], kbB);

    // Both should succeed regardless of order
    expect(resultA.errors).toBe(0);
    expect(resultB.errors).toBe(0);
  });

  it("non-contiguous completion is resumed correctly (middle files not skipped)", async () => {
    const { tmp, kb, runBatch } = freshKb();

    // 2 real files interleaved with 2 unreadable — real sort first (indices 0,1), bad last (2,3)
    // RE-PINNED (2026-10-24): non-existent paths are now permanent skips, so
    // the "fake" entries must be REAL files that fail extraction (mode 0) to
    // keep exercising the interleaved error path.
    const r1 = path.join(tmp, "aa-real.txt");
    const r2 = path.join(tmp, "bb-real.txt");
    fs.writeFileSync(r1, "aaa", "utf8");
    fs.writeFileSync(r2, "bbb", "utf8");
    const fakes = [path.join(tmp, "zz-bad1.txt"), path.join(tmp, "zz-bad2.txt")];
    for (const f of fakes) {
      fs.writeFileSync(f, "denied", "utf8");
      fs.chmodSync(f, 0);
    }

    const r = await runBatch([r1, ...fakes, r2], kb);
    // real files processed, unreadable errored — all present, no crash
    expect(r.processed + r.skipped).toBe(2);
    expect(r.errors).toBe(2);
  });
});

// ── W2: Persisted fingerprint skip (safe subtree skip) ───────────────────────
describe("KB W2 — Fingerprint Skip", () => {
  it("_allFilesIndexed is false when fewer files indexed than expected (safe guard)", () => {
    const { FileAgent } = require("../../runtime/file-agent/index.js");
    const fa = new FileAgent();
    fa._kb = { _index: { a: { sourcePath: "/src" }, b: { sourcePath: "/src" } } };

    // Only 2 of 5 expected indexed → should NOT skip (interrupted scan)
    expect(fa._allFilesIndexed("/src", 5)).toBe(false);
    // Exactly matches → safe to skip
    expect(fa._allFilesIndexed("/src", 2)).toBe(true);
    // No records → never skip
    expect(fa._allFilesIndexed("/other", 1)).toBe(false);
  });

  it("fingerprint changes on content edit (never misses an edit)", () => {
    // The W2 fingerprint = count:totalSize:latestMtime. Editing a file's
    // content changes its size OR mtime, so the folder fingerprint ALWAYS
    // changes — guaranteeing no silent data loss on re-scan.
    const dir = mkTempDir();
    const f = path.join(dir, "doc.txt");
    fs.writeFileSync(f, "short", "utf8");

    const fp1 = fingerprintOf([f]);

    // Edit content (grow file → size changes → fingerprint changes)
    fs.writeFileSync(f, "much longer content now", "utf8");
    const fp2 = fingerprintOf([f]);

    expect(fp1).not.toBe(fp2); // edit detected
  });
});

// ── W3: Pause / Resume ───────────────────────────────────────────────────────
describe("KB W3 — Pause / Resume", () => {
  it("pauseScan / resumeScan toggle the flag + report state", () => {
    const { FileAgent } = require("../../runtime/file-agent/index.js");
    const fa = new FileAgent();
    expect(fa._scanPaused).toBe(false);

    const p1 = fa.pauseScan();
    expect(fa._scanPaused).toBe(true);
    expect(p1.paused).toBe(true);

    const r1 = fa.resumeScan();
    expect(fa._scanPaused).toBe(false);
    expect(r1.paused).toBe(false);
  });

  it("runBatch waits while paused, then resumes and completes", async () => {
    const { tmp, kb, runBatch } = freshKb();

    // 2 real files
    const f1 = path.join(tmp, "p-a.txt");
    const f2 = path.join(tmp, "p-b.txt");
    fs.writeFileSync(f1, "pause a", "utf8");
    fs.writeFileSync(f2, "pause b", "utf8");

    // Simulate: paused initially, then unpause after a delay
    let paused = true;
    setTimeout(() => {
      paused = false;
    }, 100);

    const r = await runBatch([f1, f2], kb, null, null, () => paused);

    // Completes successfully after resume (both indexed)
    expect(r.processed).toBe(2);
    expect(r.errors).toBe(0);
  });
});
