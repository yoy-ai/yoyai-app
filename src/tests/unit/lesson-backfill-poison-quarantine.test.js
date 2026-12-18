/**
 * [2026-11-04] Lesson-backfill poison-item quarantine.
 *
 * THE INCIDENT: Brian 2026-11-03 logged this every ~60s for hours:
 *     Lesson backfill: 3 consecutive embed failures — deferring 456 of 1000
 *     Lesson backfill: 0 indexed, 544 skipped, 1511 still missing (total 2052)
 * Cause: a failing file counted as an EMBEDDER failure, so three un-embeddable
 * lessons aborted the whole run — and the next run started from the same sorted
 * list and hit the same three files. 1,511 lessons were held hostage by ~3 files,
 * while the embedder child kept respawning at ~1.3GB (swap hit 3.4GB).
 *
 * CONTRACT WE NOW PIN:
 *   1. An embedder-level failure (child dead / not running / crash) still aborts
 *      the run — retrying a dead child is pointless and saturating.
 *   2. An item-level failure is charged to THAT key. After 3 strikes the key is
 *      quarantined and the run CONTINUES, so 1,500 good files make progress.
 *   3. Quarantine is persisted next to vectors/ and expires after 6h.
 *   4. A key that later embeds successfully is cleared from the ledger.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
const fs = require("fs");
const os = require("os");
const path = require("path");

const SRC = path.join(__dirname, "../../memory-dci-pure/semantic.js");

/** Build a SemanticSearch whose embedLesson fails for a fixed set of keys. */
function makeInstance(dataDir, { poison = new Set(), embedderMode = "healthy" } = {}) {
  const { DCISemantic } = require(SRC);
  const s = new DCISemantic();
  s._ready = true;
  s._vectorsDir = dataDir;
  s._embedderWarmupMs = 0; // tests drive readiness explicitly; no 30s poll
  const _table = {
    add: async () => {},
    delete: async () => {},
    query: () => ({ select: () => ({ limit: () => ({ toArray: async () => [] }) }) }),
  };
  s._lessonTable = _table;
  s._table = _table; // _writeReady() gates on this one
  s._log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
  s._calls = [];
  s.embedLesson = vi.fn(async (key) => {
    s._calls.push(key);
    if (embedderMode === "dead") {
      s._lastEmbedError = "Embedder child not running";
      return false;
    }
    if (poison.has(key)) {
      s._lastEmbedError = "LanceDB add failed: bad vector row";
      return false;
    }
    return true;
  });
  // Global embedder state the loop consults.
  global.localEmbedder = {
    isReady: () => embedderMode !== "dead",
  };
  return s;
}

function makeLessonDir(names) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "w166b-"));
  for (const n of names) fs.writeFileSync(path.join(dir, `${n}.md`), `# ${n}\n\nbody`, "utf8");
  return dir;
}

describe("lesson backfill — poison item must not freeze the queue", () => {
  let dir;
  beforeEach(() => {
    vi.spyOn(global, "setTimeout").mockImplementation((fn) => {
      fn();
      return 0;
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("indexes everything EXCEPT the poison keys (the old code indexed 0)", async () => {
    dir = makeLessonDir(["a", "b", "c", "d", "e", "f"]);
    const s = makeInstance(fs.mkdtempSync(path.join(os.tmpdir(), "w166b-data-")), {
      poison: new Set(["b", "e"]),
    });
    const res = await s.backfillLessons(dir, 100);

    expect(res.indexed).toBe(4); // a, c, d, f
    expect(res.missing).toBe(2); // b, e quarantined, not "still missing"
    // The run must have reached the END of the batch, not stopped at the 3rd file.
    expect(s._calls).toEqual(["a", "b", "c", "d", "e", "f"]);
  });

  it("an EMBEDDER failure still aborts the run after 3 strikes", async () => {
    dir = makeLessonDir(["a", "b", "c", "d", "e"]);
    const s = makeInstance(fs.mkdtempSync(path.join(os.tmpdir(), "w166b-data-")), {
      embedderMode: "dead",
    });
    const res = await s.backfillLessons(dir, 100);

    expect(res.indexed).toBe(0);
    expect(s._calls.length).toBe(3); // aborted, did not hammer 5 files
  });

  it("does NOT charge strikes when the embedder is simply not up yet", async () => {
    // Production case: backfill fires at startup, ~1s before the ONNX child is
    // ready. Previously the first 3 files failed with "child not running", the
    // 3-strike abort fired, and the backlog never moved (1,511 stuck for days).
    dir = makeLessonDir(["a", "b", "c"]);
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "w166b-data-"));
    const { DCISemantic } = require(SRC);
    const s = new DCISemantic();
    s._ready = true;
    s._vectorsDir = dataDir;
    s._embedderWarmupMs = 1; // gate ON: proves we bail without charging strikes
    const _table = {
      add: async () => {},
      delete: async () => {},
      query: () => ({ select: () => ({ limit: () => ({ toArray: async () => [] }) }) }),
    };
    s._lessonTable = _table;
    s._table = _table;
    s._log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} };
    s._calls = [];
    s.embedLesson = vi.fn(async (k) => {
      s._calls.push(k);
      return true;
    });
    global.localEmbedder = { isReady: () => false }; // child still booting

    const res = await s.backfillLessons(dir, 100);

    expect(res.indexed).toBe(0);
    expect(s._calls).toEqual([]); // never even tried a file
    const ledger = path.join(dataDir, "embed-quarantine.json");
    expect(fs.existsSync(ledger)).toBe(false); // no poison strikes recorded
  });

  it("persists the quarantine ledger and skips it on the next run", async () => {
    dir = makeLessonDir(["a", "b", "c"]);
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "w166b-data-"));

    const first = makeInstance(dataDir, { poison: new Set(["b"]) });
    // Three passes → strike 3 on "b".
    for (let i = 0; i < 3; i++) await first.backfillLessons(dir, 100);

    const ledger = path.join(dataDir, "embed-quarantine.json");
    expect(fs.existsSync(ledger)).toBe(true);
    const parsed = JSON.parse(fs.readFileSync(ledger, "utf8"));
    expect(parsed.b.n).toBeGreaterThanOrEqual(3);

    // Next (fresh instance, same data dir) must not even attempt "b".
    const second = makeInstance(dataDir, { poison: new Set(["b"]) });
    await second.backfillLessons(dir, 100);
    expect(second._calls).not.toContain("b");
    expect(second._calls).toContain("a");
    expect(second._calls).toContain("c");
  });
});
