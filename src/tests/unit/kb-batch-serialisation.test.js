/**
 * kb-batch-serialisation.test.js — Unit test for the 2026-09-14 overload fix
 *
 * Regression guards:
 *   1. Concurrent runBatch() calls are serialised — one batch in flight at a time
 *      (before the fix, N Telegram file drops spawned N concurrent batches with
 *      up to 4 workers each → provider 429 storms + ONNX memory blow-up)
 *   2. processFile awaits the async KnowledgeBase.save(), so a batch never
 *      reports "done" while its own record writes are still in flight
 *   3. getBatchQueueDepth() reports queue backpressure
 *
 * Run: npm test
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
// Single owner for bounded "at most once per process" warns (src/tools/warn-once-owner.js).
const { makeWarnOnce, emsg } = require("../../tools/warn-once-owner");

const { runBatch, getBatchQueueDepth } = require("../../runtime/file-agent/ingestion-coordinator.js");

const warnCleanup = makeWarnOnce("kb-batch-serial");

function createTempDir() {
  const tmp = path.join(os.tmpdir(), `yoy-kb-serial-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(tmp, { recursive: true });
  return tmp;
}

/** Minimal KnowledgeBase stub that records observed concurrency. */
function makeStubKb(tmp, observed) {
  return {
    _filesDir: path.join(tmp, "files"),
    _index: {},
    needsProcessing: () => true,
    prepareRecord: (fp, stat) => ({
      fileId: path.basename(fp),
      filename: path.basename(fp),
      path: fp,
      type: "txt",
      rawText: "hello world",
      file_date: stat ? stat.mtimeMs : 0,
    }),
    save: async () => {
      observed.inFlight++;
      observed.peak = Math.max(observed.peak, observed.inFlight);
      // Yield + delay so overlap is reliably observable if serialisation breaks
      await new Promise((r) => setTimeout(r, 20));
      observed.inFlight--;
    },
    _flushIndex: async () => {},
  };
}

// Single owners for the per-test preamble (was hand-copied in all three tests).
function makeHarness(tmp) {
  const observed = { inFlight: 0, peak: 0 };
  const kb = makeStubKb(tmp, observed);
  fs.mkdirSync(kb._filesDir, { recursive: true });
  return { observed, kb };
}

function seedFiles(tmp, prefix, count) {
  return Array.from({ length: count }, (_, i) => {
    const p = path.join(tmp, `${prefix}${i}.txt`);
    fs.writeFileSync(p, "hello");
    return p;
  });
}

describe("KB batch serialisation — overload fix", () => {
  let tmp;

  beforeEach(() => {
    tmp = createTempDir();
  });
  afterEach(() => {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch (e) {
      warnCleanup("tmpdir-rm", "temp dir cleanup failed: " + emsg(e));
    }
  });

  it("never runs two batches concurrently (peak concurrency = 1)", async () => {
    const { observed, kb } = makeHarness(tmp);

    // Fire 5 batches at once — exactly what 5 rapid Telegram file drops do
    await Promise.all(seedFiles(tmp, "f", 5).map((p) => runBatch([p], kb)));

    expect(observed.peak).toBe(1);
  });

  it("reports queue depth while batches are waiting", async () => {
    const { kb } = makeHarness(tmp);

    const pending = seedFiles(tmp, "q", 4).map((p) => runBatch([p], kb));
    const depth = getBatchQueueDepth();
    expect(depth.queued + depth.inFlight).toBeGreaterThan(0);

    await Promise.all(pending);
    // Queue drains back to idle
    const after = getBatchQueueDepth();
    expect(after.inFlight).toBe(0);
    expect(after.queued).toBe(0);
  });

  it("a failing batch does not break the queue for later batches", async () => {
    const { observed, kb } = makeHarness(tmp);

    const good = path.join(tmp, "good.txt");
    fs.writeFileSync(good, "hello");

    // Reject the first batch's save, then delegate — no hand-copied bookkeeping
    const realSave = kb.save;
    let first = true;
    kb.save = async () => {
      if (first) {
        first = false;
        throw new Error("simulated write failure");
      }
      return realSave();
    };

    const r1 = await runBatch([good], kb);
    const r2 = await runBatch([good], kb);

    expect(r1.errors).toBe(1); // failure surfaced as a batch error, not a crash
    expect(r2.processed).toBe(1); // queue still healthy
    expect(observed.peak).toBe(1);
  });
});
