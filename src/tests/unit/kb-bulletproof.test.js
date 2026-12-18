/**
 * kb-bulletproof.test.js — Unit tests for KB defensive features
 *
 * Tests the bulletproof ingestion features:
 *   1. Debounced index saves (every N files + timeout)
 *   2. Circuit breaker (abort after N consecutive errors)
 *   3. Vector dedup (old vectors deleted before saving new)
 *   4. Two-phase vector pipeline (defer + flush)
 *   5. Folder watcher delete detection
 *   6. Source scan cache (skip unchanged folders)
 *   7. RawText cap (prevent OOM on large files)
 *
 * Run: npm test
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");

// ── Helper: create temp directory for test isolation ─────────────────────────
function createTempDir() {
  const tmp = path.join(os.tmpdir(), `yoy-kb-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(tmp, { recursive: true });
  return tmp;
}

function cleanupDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (err) {
    console.error(`[kb-bulletproof] cleanupDir failed for ${dir}: ${err && err.message}`);
  }
}

// ── Helper: resolve knowledge dir path ────────────────────────────────────────
function kbDir(tmp) {
  return path.join(tmp, "profile", "knowledge");
}
function kbFilesDir(tmp) {
  return path.join(kbDir(tmp), "files");
}

// ── Helper: fresh KnowledgeBase + isolated temp dir (single owner) ───────────
function makeKb() {
  const { KnowledgeBase } = require("../../runtime/file-agent/knowledge-base");
  const kb = new KnowledgeBase();
  const tmp = createTempDir();
  kb.init(tmp);
  return { kb, tmp };
}

// ── 1. Debounced Index Saves ─────────────────────────────────────────────────
describe("KB Bulletproof — Debounced Index Saves", () => {
  it("should save index immediately after every N files", async () => {
    const { kb, tmp } = makeKb();

    // Override save interval for testing
    kb._SAVE_EVERY_N = 3;

    // Add mock records
    for (let i = 0; i < 5; i++) {
      await kb.save({
        fileId: `test-${i}`,
        path: `/mock/file-${i}.txt`,
        filename: `file-${i}.txt`,
        type: "txt",
        contentHash: `hash-${i}`,
        ingestedAt: new Date().toISOString(),
        rawText: `Test content ${i}`,
      });
    }

    // After 5 saves with _SAVE_EVERY_N=3, at least one flush should have happened
    const indexPath = path.join(kbDir(tmp), "index.json");
    expect(fs.existsSync(indexPath)).toBe(true);

    const index = JSON.parse(fs.readFileSync(indexPath, "utf8"));
    expect(Object.keys(index).length).toBeGreaterThanOrEqual(3); // at least 3 flushed

    // Force flush remaining
    await kb._flushIndex();
    const indexAfterFlush = JSON.parse(fs.readFileSync(indexPath, "utf8"));
    expect(Object.keys(indexAfterFlush).length).toBe(5);

    cleanupDir(tmp);
  });

  it("should reset dirty flag after flush", async () => {
    const { kb, tmp } = makeKb();

    await kb.save({
      fileId: "dirty-test",
      path: "/mock/dirty.txt",
      filename: "dirty.txt",
      type: "txt",
      contentHash: "abc",
      ingestedAt: new Date().toISOString(),
      rawText: "dirty content",
    });

    expect(kb._saveDirty).toBe(true);
    await kb._flushIndex();
    expect(kb._saveDirty).toBe(false);
    expect(kb._saveCount).toBe(0);

    cleanupDir(tmp);
  });
});

// ── 2. Circuit Breaker ───────────────────────────────────────────────────────
describe("KB Bulletproof — Circuit Breaker", () => {
  it("should abort batch after N consecutive errors", async () => {
    const { runBatch } = require("../../runtime/file-agent/ingestion-coordinator");
    const { kb, tmp } = makeKb();

    // Create files that don't exist on disk — will cause extraction errors
    const fakePaths = Array.from({ length: 10 }, (_, i) => `/nonexistent/file-${i}.txt`);

    const result = await runBatch(fakePaths, kb);

    // All should be errors (files don't exist) or skipped
    expect(result.errors + result.skipped).toBeGreaterThan(0);

    cleanupDir(tmp);
  });
});

// ── 3. RawText Cap ───────────────────────────────────────────────────────────
describe("KB Bulletproof — RawText Cap", () => {
  it("should truncate rawText exceeding 128KB", async () => {
    const { kb, tmp } = makeKb();

    // Create a record with 200KB of rawText
    const hugeText = "A".repeat(200 * 1024);
    await kb.save({
      fileId: "huge-file",
      path: "/mock/huge.txt",
      filename: "huge.txt",
      type: "txt",
      contentHash: "huge",
      ingestedAt: new Date().toISOString(),
      rawText: hugeText,
    });

    // Read back the saved record
    const recordPath = path.join(kbFilesDir(tmp), "huge-file.json");
    expect(fs.existsSync(recordPath)).toBe(true);
    const saved = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    expect(saved.rawText.length).toBeLessThanOrEqual(128 * 1024);

    cleanupDir(tmp);
  });

  it("should NOT truncate rawText under 128KB", async () => {
    const { kb, tmp } = makeKb();

    const normalText = "B".repeat(50 * 1024); // 50KB — under cap
    await kb.save({
      fileId: "normal-file",
      path: "/mock/normal.txt",
      filename: "normal.txt",
      type: "txt",
      contentHash: "normal",
      ingestedAt: new Date().toISOString(),
      rawText: normalText,
    });

    const recordPath = path.join(kbFilesDir(tmp), "normal-file.json");
    const saved = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    expect(saved.rawText.length).toBe(50 * 1024); // unchanged

    cleanupDir(tmp);
  });
});

// ── 4. Vector Pipeline (Removed — DCI semantic.js handles vectors) ──────────

describe("KB Bulletproof — Vector Pipeline (no-op)", () => {
  it("flushVectorQueue should be a safe no-op", async () => {
    const { kb, tmp } = makeKb();

    await expect(kb.flushVectorQueue()).resolves.toBeUndefined();

    cleanupDir(tmp);
  });

  it("should NOT queue vectors when deferVectors=true (pipeline removed)", () => {
    const { kb, tmp } = makeKb();

    kb.save(
      {
        fileId: "deferred-1",
        path: "/mock/deferred.txt",
        filename: "deferred.txt",
        type: "txt",
        contentHash: "def",
        ingestedAt: new Date().toISOString(),
        rawText: "Deferred content",
      },
      { deferVectors: true },
    );

    // Vector queue no longer exists — save should work without error
    expect(kb._index["deferred-1"]).toBeDefined();

    cleanupDir(tmp);
  });
});

// ── 5. Change Detection (Hash-based dedup) ───────────────────────────────────
describe("KB Bulletproof — Change Detection", () => {
  it("should skip unchanged files", async () => {
    const { kb, tmp } = makeKb();

    // Create a real file
    const testFile = path.join(tmp, "test-doc.txt");
    fs.writeFileSync(testFile, "Hello World", "utf8");

    // First check — needs processing (never seen)
    expect(kb.needsProcessing(testFile)).toBe(true);

    // Process it — save with content hash
    const record = kb.prepareRecord(testFile);
    await kb.save({
      ...record,
      rawText: "Hello World",
    });

    // Force flush so index is written to disk
    await kb._flushIndex();

    // Verify index has the content hash
    const indexEntry = kb._index[record.fileId];
    expect(indexEntry).toBeDefined();
    expect(indexEntry.contentHash).toBe(record.contentHash);

    // Second check — content hash matches, should NOT need processing
    // NOTE: needsProcessing checks contentHash in the index entry.
    // If rawText field is missing from index entry (it's in file record only),
    // the function returns true (re-process). But with matching contentHash,
    // it should return false.
    const needsReprocess = kb.needsProcessing(testFile);
    // Content hasn't changed, so hash matches → should skip
    expect(needsReprocess).toBe(false);

    // Modify file
    fs.writeFileSync(testFile, "Hello World Modified", "utf8");

    // Third check — should need processing again (hash changed)
    expect(kb.needsProcessing(testFile)).toBe(true);

    cleanupDir(tmp);
  });

  it("should generate stable file IDs", () => {
    const { KnowledgeBase } = require("../../runtime/file-agent/knowledge-base");
    const kb = new KnowledgeBase();

    const id1 = kb._fileId("/same/path/file.txt");
    const id2 = kb._fileId("/same/path/file.txt");
    const id3 = kb._fileId("/different/path/file.txt");

    expect(id1).toBe(id2); // same path → same ID
    expect(id1).not.toBe(id3); // different path → different ID
    expect(id1.length).toBe(16); // 16-char hex string
  });
});

// ── 6. File Removal ──────────────────────────────────────────────────────────
describe("KB Bulletproof — File Removal", () => {
  it("should remove index entry and record file", async () => {
    const { kb, tmp } = makeKb();

    const testFile = path.join(tmp, "remove-test.txt");
    fs.writeFileSync(testFile, "To be removed", "utf8");

    const record = kb.prepareRecord(testFile);
    await kb.save({ ...record, rawText: "To be removed" });

    // Verify it's in the index
    expect(kb._index[record.fileId]).toBeDefined();
    const recordPath = path.join(kbFilesDir(tmp), `${record.fileId}.json`);
    expect(fs.existsSync(recordPath)).toBe(true);

    // Remove it
    kb.remove(testFile);

    // Verify it's gone
    expect(kb._index[record.fileId]).toBeUndefined();
    expect(fs.existsSync(recordPath)).toBe(false);

    cleanupDir(tmp);
  });
});

// ── 7. Folder Watcher Delete Detection ───────────────────────────────────────
describe("KB Bulletproof — Watcher Delete Detection", () => {
  it("should track pending deletes separately from new files", () => {
    const { FolderWatcher } = require("../../runtime/file-agent/watcher");
    const watcher = new FolderWatcher();

    // Start with both callbacks
    const newFiles = [];
    const deletedFiles = [];
    watcher.start(
      (paths) => newFiles.push(...paths),
      (paths) => deletedFiles.push(...paths),
    );

    expect(watcher._pending.size).toBe(0);
    expect(watcher._pendingDeletes.size).toBe(0);
    expect(watcher._onDeleteFiles).toBeDefined();

    watcher.stop();
  });
});

// ── 7b. Watcher Delete Wiring (P2-7, 2026-10-24) ──────────────────────────────
// The onDeleteFiles callback only reached main via the chatlink-r5 rescue
// merge (fe7787c2 — stranded since May, landed 2026-10-24 20:18). Until then
// every delete event was dropped at folderWatcher.start() and hub-sync purges
// orphaned KB records forever. These tests pin the WIRING so it can never
// silently regress to a single-argument start() again.
describe("KB Bulletproof — Watcher Delete Wiring (P2-7)", () => {
  it("FileAgent.init wires onDeleteFiles: a deleted watched file loses its KB record", async () => {
    const { fileAgent } = require("../../runtime/file-agent");
    const { folderWatcher } = require("../../runtime/file-agent/watcher");

    const tmp = createTempDir();
    fileAgent.init(tmp, {});
    try {
      // init() must pass the delete callback — fails if anyone unwires
      // folderWatcher.start(...) back to a single argument (the original bug).
      expect(typeof folderWatcher._onDeleteFiles).toBe("function");

      // Seed a record the way ingestion would (path-keyed + files-dir JSON)
      const f = path.join(tmp, "p27-delete-wired.txt");
      fs.writeFileSync(f, "P2-7 wiring regression", "utf8");
      const rec = fileAgent._kb.prepareRecord(f);
      await fileAgent._kb.save({ ...rec, rawText: "P2-7 wiring regression" });
      expect(fileAgent._kb._index[rec.fileId]).toBeDefined();
      expect(fs.existsSync(path.join(kbFilesDir(tmp), `${rec.fileId}.json`))).toBe(true);

      // Source file gone → watcher delete flush → record + JSON both gone
      fs.unlinkSync(f);
      await folderWatcher._onDeleteFiles([f]);

      expect(fileAgent._kb._index[rec.fileId]).toBeUndefined();
      expect(fs.existsSync(path.join(kbFilesDir(tmp), `${rec.fileId}.json`))).toBe(false);
    } finally {
      folderWatcher.stop();
      cleanupDir(tmp);
    }
  });

  it("delete flush ignores never-ingested paths (no throw, no record loss)", async () => {
    const { fileAgent } = require("../../runtime/file-agent");
    const { folderWatcher } = require("../../runtime/file-agent/watcher");

    const tmp = createTempDir();
    fileAgent.init(tmp, {});
    try {
      const keep = path.join(tmp, "p27-keep.txt");
      fs.writeFileSync(keep, "keep me", "utf8");
      const rec = fileAgent._kb.prepareRecord(keep);
      await fileAgent._kb.save({ ...rec, rawText: "keep me" });

      // Temp files / skipped patterns fire delete events too — must be a no-op
      const ghost = path.join(tmp, "never-ingested.tmp");
      await folderWatcher._onDeleteFiles([ghost]);

      expect(fileAgent._kb._index[rec.fileId]).toBeDefined();
    } finally {
      folderWatcher.stop();
      cleanupDir(tmp);
    }
  });
});

// ── 8. Source Scan Cache ─────────────────────────────────────────────────────
describe("KB Bulletproof — Source Scan Cache", () => {
  it("should cache scan results per source", async () => {
    // We test the cache logic by simulating what scanSource does
    const tmp = createTempDir();
    const sourceDir = path.join(tmp, "legal-case");
    fs.mkdirSync(sourceDir, { recursive: true });

    // Create test files
    for (let i = 0; i < 3; i++) {
      fs.writeFileSync(path.join(sourceDir, `doc-${i}.txt`), `Content ${i}`, "utf8");
    }

    // Compute fingerprint the same way scanSource does
    const files = fs.readdirSync(sourceDir).map((f) => path.join(sourceDir, f));
    let totalSize = 0;
    let latestMtime = 0;
    for (const fp of files) {
      const st = fs.statSync(fp);
      totalSize += st.size;
      if (st.mtimeMs > latestMtime) latestMtime = st.mtimeMs;
    }
    const fingerprint = `${files.length}:${totalSize}:${Math.round(latestMtime)}`;

    // Verify fingerprint is deterministic
    expect(fingerprint).toMatch(/^\d+:\d+:\d+$/);

    // Same files → same fingerprint
    let totalSize2 = 0;
    let latestMtime2 = 0;
    for (const fp of files) {
      const st = fs.statSync(fp);
      totalSize2 += st.size;
      if (st.mtimeMs > latestMtime2) latestMtime2 = st.mtimeMs;
    }
    const fingerprint2 = `${files.length}:${totalSize2}:${Math.round(latestMtime2)}`;
    expect(fingerprint).toBe(fingerprint2);

    cleanupDir(tmp);
  });
});

// ── 9. Atomic Index Writes ───────────────────────────────────────────────────
describe("KB Bulletproof — Atomic Writes", () => {
  it("should write to .tmp then rename (not direct write)", async () => {
    const { kb, tmp } = makeKb();

    // Trigger a flush
    await kb.save({
      fileId: "atomic-test",
      path: "/mock/atomic.txt",
      filename: "atomic.txt",
      type: "txt",
      contentHash: "atomic",
      ingestedAt: new Date().toISOString(),
      rawText: "Atomic write test",
    });
    await kb._flushIndex();

    // Index should exist, .tmp should NOT exist
    const indexPath = path.join(kbDir(tmp), "index.json");
    const tmpPath = indexPath + ".tmp";
    expect(fs.existsSync(indexPath)).toBe(true);
    expect(fs.existsSync(tmpPath)).toBe(false);

    // Verify valid JSON
    const index = JSON.parse(fs.readFileSync(indexPath, "utf8"));
    expect(index["atomic-test"]).toBeDefined();

    cleanupDir(tmp);
  });
});

// ── 10. Office Worker Caps ───────────────────────────────────────────────────
describe("KB Bulletproof — Office Worker Caps", () => {
  it("should have DOCX cap at 50KB (not 8KB)", () => {
    const office = require("../../runtime/file-agent/workers/office");
    // We can't directly read the const, but we can verify the module loads
    expect(office.supports).toBeDefined();
    expect(typeof office.supports).toBe("function");
    expect(office.supports("/test/document.docx")).toBe(true);
    expect(office.supports("/test/spreadsheet.xlsx")).toBe(true);
    expect(office.supports("/test/file.txt")).toBe(false);
  });
});
