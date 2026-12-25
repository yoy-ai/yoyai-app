/**
 * [LaneB 2026-11-09 b24] Pin — sdk-tail5 silent-catch fixes (Bible §5).
 *
 * Five fixes pinned (all were zero-signal fail-opens):
 *   A. aco.js offloadOversizeMessage artifact write failure — silent downgrade
 *      from zero-loss offload to LOSSY truncation. Counter + warn-once;
 *      lossy-fallback return pinned (fail-open, never throws).
 *   B1. lesson-backfill-scheduler corrupt/unreadable completion flag — silent
 *      re-arm. Counter + warn-once; re-arm pinned.
 *   B2. lesson-backfill completion flag write failure — silent re-run of a
 *      1,000-file embed on every boot. Counter + warn-once; run completes.
 *   C. archive-extractor document-extractor lazy require failure — embedded
 *      DOCX/PDF silently listed without text. Counter + warn-once; entry
 *      still listed (fail-open).
 *   D. document-extractor spreadsheet crash masquerading as an empty file.
 *      Counter + warn-once; status:"empty" return pinned (fail-open).
 *
 * Fail-open semantics NEVER change. Happy paths carry zero visibility tax.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { zipSync, strToU8 } from "fflate";

const CWD = process.cwd();
const ACO = path.join(CWD, "src/runtime/sdk/aco.js");
const LBS = path.join(CWD, "src/runtime/sdk/lesson-backfill-scheduler.js");
// [lesson-hit 2026-12-22] Backfill v4 adds the fleet-hub dir — read the version
// from the module so a future bump never needs a test edit.
const BFV = require(LBS).BACKFILL_VERSION;
const AX = path.join(CWD, "src/ai/archive-extractor.js");
const DX = path.join(CWD, "src/ai/document-extractor.js");
const DX_PATH = path.join(CWD, "src/runtime/logger.js");

function freshRequire(mod) {
  delete require.cache[require.resolve(mod)];
  return require(mod);
}

function tmpRoot(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

let warnSpy;
beforeEach(() => {
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  warnSpy.mockRestore();
  vi.useRealTimers();
});

// ── A. aco oversize artifact write failure ──────────────────────────────────
describe("A. aco.js offloadOversizeMessage — artifact write failure", () => {
  it("A1. write failure: counter +1, warn-once, falls back to LOSSY truncation (fail-open pinned)", () => {
    // Poison the aco module logger BEFORE first load in this process.
    const loggerPath = require.resolve(DX_PATH);
    const realLogger = require.cache[loggerPath];
    const calls = [];
    require.cache[loggerPath] = {
      id: loggerPath,
      filename: loggerPath,
      loaded: true,
      exports: {
        debug() {},
        info() {},
        error() {},
        warn(...a) {
          calls.push(a.join(" "));
        },
      },
    };
    try {
      const aco = freshRequire(ACO);
      // ENOTDIR: artifactDir under a regular file → mkdirSync must throw.
      const blocker = path.join(tmpRoot("laneb-aco-"), "blocker.txt");
      fs.writeFileSync(blocker, "x", "utf8");
      const badDir = path.join(blocker, "sub");
      const res = aco.offloadOversizeMessage("A".repeat(50_000), 20_000, badDir);
      expect(res.offloaded).toBe(false); // zero-loss path abandoned…
      expect(res.artifactPath).toBe(null);
      expect(res.truncated).toBe(true); // …visible lossy fallback engaged
      const c1 = aco.__getLaneBOversizeCountersForTest();
      expect(c1.oversizeArtifactWriteFailures).toBe(1);
      aco.offloadOversizeMessage("B".repeat(50_000), 20_000, badDir);
      expect(aco.__getLaneBOversizeCountersForTest().oversizeArtifactWriteFailures).toBe(2);
      expect(calls.length).toBe(1); // warn-once per process
      expect(calls[0]).toMatch(/oversize artifact write failed/);
    } finally {
      if (realLogger) require.cache[loggerPath] = realLogger;
      else delete require.cache[loggerPath];
    }
  });

  it("A2. happy path: zero-loss offload, counter 0, no warn (zero visibility tax)", () => {
    const dir = path.join(tmpRoot("laneb-aco2-"), "artifacts");
    const aco = freshRequire(ACO);
    const res = aco.offloadOversizeMessage("C".repeat(50_000), 20_000, dir);
    expect(res.offloaded).toBe(true);
    expect(res.truncated).toBe(false);
    expect(fs.existsSync(res.artifactPath)).toBe(true);
    expect(fs.readFileSync(res.artifactPath, "utf8")).toBe("C".repeat(50_000)); // full fidelity
    expect(aco.__getLaneBOversizeCountersForTest().oversizeArtifactWriteFailures).toBe(0);
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

// ── B. lesson-backfill-scheduler flag integrity ─────────────────────────────
describe("B. lesson-backfill-scheduler — completion flag integrity", () => {
  function makeDataDir() {
    const dataDir = tmpRoot("laneb-lbs-");
    const vectors = path.join(dataDir, "vectors"); // [flag-home 2026-12-22] flag now lives beside the live index
    fs.mkdirSync(vectors, { recursive: true });
    return { dataDir, vectors };
  }
  const fakeSemantic = (r) => ({ backfillLessons: vi.fn(async () => r) });

  it("B1. corrupt flag file: read-failure counter +1, warn-once, re-arms (fail-open)", () => {
    vi.useFakeTimers();
    const { dataDir, vectors } = makeDataDir();
    fs.writeFileSync(path.join(vectors, ".lessons-backfilled"), "NOT-JSON{", "utf8");
    const calls = [];
    const logger = {
      debug() {},
      warn(...a) {
        calls.push(a.join(" "));
      },
    };
    const lbs = freshRequire(LBS);
    lbs.scheduleLessonBackfill({
      semantic: fakeSemantic({ missing: 0, indexed: 1, skipped: 0, total: 1 }),
      dataDir,
      logger,
    });
    const c = lbs.__getLaneBBackfillCountersForTest();
    expect(c.backfillFlagReadFailures).toBe(1);
    expect(c.backfillFlagWriteFailures).toBe(0);
    expect(calls.length).toBe(1);
    expect(calls[0]).toMatch(/flag unreadable/);
  });

  it("B2. flag write failure: write-failure counter +1, warn-once, run still completes (fail-open)", async () => {
    vi.useFakeTimers();
    const dataDir = tmpRoot("laneb-lbs2-");
    const dci = path.join(dataDir, "profile", "memories", "dci");
    fs.mkdirSync(dci, { recursive: true });
    fs.writeFileSync(path.join(dci, "vectors"), "i-am-a-file", "utf8"); // ENOTDIR on write
    const calls = [];
    const logger = {
      debug() {},
      warn(...a) {
        calls.push(a.join(" "));
      },
    };
    const lbs = freshRequire(LBS);
    const ran = fakeSemantic({ missing: 0, indexed: 1, skipped: 0, total: 1 });
    lbs.scheduleLessonBackfill({ semantic: ran, dataDir, logger });
    await vi.advanceTimersByTimeAsync(46_000);
    expect(ran.backfillLessons).toHaveBeenCalledTimes(1); // backfill itself still ran
    const c = lbs.__getLaneBBackfillCountersForTest();
    expect(c.backfillFlagWriteFailures).toBe(1);
    expect(c.backfillFlagReadFailures).toBe(0); // missing ≠ unreadable
    expect(calls.length).toBe(1);
    expect(calls[0]).toMatch(/completion flag write failed/);
  });

  it("B3. happy path: flag written, counters 0, no warn (zero visibility tax)", async () => {
    vi.useFakeTimers();
    const { dataDir, vectors } = makeDataDir();
    const logger = {
      debug() {},
      warn() {
        throw new Error("must not warn");
      },
    };
    const lbs = freshRequire(LBS);
    lbs.scheduleLessonBackfill({
      semantic: fakeSemantic({ missing: 0, indexed: 1, skipped: 0, total: 1 }),
      dataDir,
      logger,
    });
    await vi.advanceTimersByTimeAsync(46_000);
    const flagPath = path.join(vectors, ".lessons-backfilled");
    expect(fs.existsSync(flagPath)).toBe(true);
    expect(JSON.parse(fs.readFileSync(flagPath, "utf8")).v).toBe(BFV);
    const c = lbs.__getLaneBBackfillCountersForTest();
    expect(c.backfillFlagReadFailures).toBe(0);
    expect(c.backfillFlagWriteFailures).toBe(0);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  // [2026-12-05] Live incident: production flags on TWO profiles were written
  // 30s apart (2026-12-03 20:58/20:59) claiming {indexed:0, skipped:4532,
  // missing:0} while dci_lessons held 6 rows — 4,526 lessons stranded because
  // a zero-indexed "complete" flag is indistinguishable from a healthy dedup
  // re-run's result. The flag alone cannot prove the table holds the keys, so
  // the only safe reading of it is: unverified → re-arm (dedup makes the
  // re-run cheap; a fake flag strands the whole index).
  it("B4. zero-indexed 'complete' flag (indexed:0, skipped>0, missing:0) is UNVERIFIED — re-arms and runs backfill", async () => {
    vi.useFakeTimers();
    const { dataDir, vectors } = makeDataDir();
    const poisoned = {
      at: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(), // fresh (2 days) — age check alone would trust it
      v: BFV,
      indexed: 0,
      skipped: 4532,
      total: 4532,
      missing: 0,
    };
    fs.writeFileSync(path.join(vectors, ".lessons-backfilled"), JSON.stringify(poisoned), "utf8");
    const calls = [];
    const logger = {
      debug() {},
      warn(...a) {
        calls.push(a.join(" "));
      },
    };
    const lbs = freshRequire(LBS);
    const ran = fakeSemantic({ missing: 0, indexed: 0, skipped: 4532, total: 4532 });
    lbs.scheduleLessonBackfill({ semantic: ran, dataDir, logger });
    await vi.advanceTimersByTimeAsync(46_000);
    expect(ran.backfillLessons).toHaveBeenCalledTimes(1); // re-armed despite fresh v3 flag
    expect(calls.length).toBe(1);
    expect(calls[0]).toMatch(/zero-indexed/i);
  });

  it("B5. verified flag (indexed>0, fresh, v3) does NOT re-arm — no over-trigger", async () => {
    vi.useFakeTimers();
    const { dataDir, vectors } = makeDataDir();
    const verified = {
      at: new Date().toISOString(),
      v: BFV,
      indexed: 1,
      skipped: 0,
      total: 1,
      missing: 0,
    };
    fs.writeFileSync(path.join(vectors, ".lessons-backfilled"), JSON.stringify(verified), "utf8");
    const logger = {
      debug() {},
      warn() {
        throw new Error("must not warn");
      },
    };
    const lbs = freshRequire(LBS);
    const ran = fakeSemantic({ missing: 0, indexed: 1, skipped: 0, total: 1 });
    lbs.scheduleLessonBackfill({ semantic: ran, dataDir, logger });
    await vi.advanceTimersByTimeAsync(46_000);
    expect(ran.backfillLessons).not.toHaveBeenCalled(); // trusted: real indexed work behind it
  });
});

// ── C. archive-extractor embedded-DOCX require failure ──────────────────────
describe("C. archive-extractor — document-extractor unavailable", () => {
  const zippedDocx = () => Buffer.from(zipSync({ "report.docx": strToU8("fake docx payload") }));

  it("C1. lazy require failure: counter +1, warn-once, entry still listed (fail-open)", () => {
    const Module = require("module");
    const origLoad = Module._load;
    Module._load = function (req) {
      if (req === "./document-extractor") throw new Error("dx unavailable");
      return origLoad.apply(this, arguments);
    };
    try {
      const ax = freshRequire(AX);
      const res = ax.extractZipFromBuffer(zippedDocx());
      expect(res.text).toContain("report.docx"); // entry still listed — fail-open
      const c1 = ax.__getLaneBArchiveCountersForTest();
      expect(c1.embeddedDocRequireFailures).toBe(1);
      ax.extractZipFromBuffer(zippedDocx());
      expect(ax.__getLaneBArchiveCountersForTest().embeddedDocRequireFailures).toBe(2);
      expect(warnSpy).toHaveBeenCalledTimes(1); // warn-once
      expect(warnSpy.mock.calls[0][0]).toMatch(/document-extractor unavailable/);
    } finally {
      Module._load = origLoad;
    }
  });

  it("C2. happy path: plain text entry extracted, counter 0, no warn", () => {
    const ax = freshRequire(AX);
    const zip = Buffer.from(zipSync({ "note.txt": strToU8("hello from inside the zip") }));
    const res = ax.extractZipFromBuffer(zip);
    expect(res.text).toContain("hello from inside the zip");
    expect(ax.__getLaneBArchiveCountersForTest().embeddedDocRequireFailures).toBe(0);
    expect(warnSpy).not.toHaveBeenCalled();
  });
});

// ── D. document-extractor spreadsheet crash ≠ empty file ────────────────────
describe("D. document-extractor — spreadsheet crash visibility", () => {
  it("D1. extractor throw: counter +1, warn-once, status empty (fail-open pinned)", async () => {
    const dx = freshRequire(DX);
    const ssPath = require.resolve(path.join(CWD, "src/ai/spreadsheet-extractor.js"));
    const realSS = require.cache[ssPath];
    require.cache[ssPath] = {
      id: ssPath,
      filename: ssPath,
      loaded: true,
      exports: {
        extractSpreadsheetAsset: () => {
          throw new Error("sheet boom");
        },
      },
    };
    try {
      const local = path.join(tmpRoot("laneb-dx-"), "budget.xlsx");
      fs.writeFileSync(local, "PK-fake", "utf8");
      const res = await dx.extractDocumentAsset({ name: "budget.xlsx", mimeType: "", transport: { localPath: local } });
      expect(res.status).toBe("empty"); // fail-open pinned — never throws
      expect(res.kind).toBe("spreadsheet");
      const c1 = dx.__getLaneBDocExtractCountersForTest();
      expect(c1.spreadsheetExtractFailures).toBe(1);
      await dx.extractDocumentAsset({ name: "budget.xlsx", mimeType: "", transport: { localPath: local } });
      expect(dx.__getLaneBDocExtractCountersForTest().spreadsheetExtractFailures).toBe(2);
      expect(warnSpy).toHaveBeenCalledTimes(1); // warn-once
      expect(warnSpy.mock.calls[0][0]).toMatch(/spreadsheet extraction failed/);
    } finally {
      if (realSS) require.cache[ssPath] = realSS;
      else delete require.cache[ssPath];
    }
  });
});
