/**
 * Pin test — image-enrichment silent-catch fixes (2026-11-09, Bible §5).
 *
 * WHY (audited 2026-11-09): 5 SILENT sites in the image-enrichment cluster
 * answered nobody — cache sweeps skipped entries / aborted mid-way invisibly,
 * the U2 zero-image stats went blind on unreadable logs, vision-client
 * require failures (install anomaly) degraded every chat image to
 * no-vision-proof with zero trace, and doc-image per-query failures stayed
 * telemetry-only. Convention: fact-extractor load(), summarizer bb33af9a9,
 * local-embedder-parts 4aa9f7057.
 *
 * This test pins:
 *   1. sweep(): unstat-able entry → statFailures counted + warned once,
 *      sweep keeps going (fail-open).
 *   2. sweep(): eviction log write failure → warned, deletions still recorded.
 *   3. getStats(): non-ENOENT log read failure → warned (stats undercount
 *      audibly); ENOENT stays silent (normal no-log-yet day).
 *   4. getVisionClient(): require failure → warns once per process
 *      (source-pinned: module-private, no seam).
 *   5. resolveDocImages(): per-query error → console.warn + telemetry "error"
 *      + placeholder stripped (fail-closed no-image unchanged).
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { createRequire } from "module";
import { mkTmpDir } from "../helpers/tmp-dir.js";

const require2 = createRequire(import.meta.url);
const fs = require2("fs");
const os = require2("os");
const path = require2("path");
const hygiene = require2("../../ai/image-enrichment/cache-hygiene.js");
const telemetry = require2("../../ai/image-enrichment/telemetry.js");
const facade = require2("../../ai/image-enrichment.js");
const docFactory = require2("../../ai/image-enrichment/document-images.js");

const NOW = new Date(2026, 10, 9, 12, 0, 0).getTime();
const YESTERDAY = new Date(2026, 10, 8, 10, 0, 0).getTime();

const tmpDir = (p) => mkTmpDir(p);
function addFile(dir, name, mtime, bytes = 1024) {
  const p = path.join(dir, name);
  fs.writeFileSync(p, Buffer.alloc(bytes, 1));
  fs.utimesSync(p, new Date(mtime), new Date(mtime));
  return p;
}
function makeResolver({ searchThrows } = {}) {
  return docFactory.createDocumentImageResolver({
    fs,
    https: require2("https"),
    path,
    pixabaySearch: searchThrows
      ? async () => {
          throw new Error("pixabay down");
        }
      : async () => ({ hits: [] }),
    hardFilter: (h) => Boolean(h && h.webformatURL),
    downloadToTemp: async (u) => "/tmp/fake-" + String(u).split("/").pop(),
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("image-enrichment silent-catch answers", () => {
  it("sweep(): unstat-able entry → statFailures=1, ONE warn, sweep survives", () => {
    const dir = tmpDir("imgcache-sc-");
    addFile(dir, "gone.jpg", YESTERDAY);

    const warns = [];
    const warnSpy = vi.spyOn(console, "warn").mockImplementation((m) => warns.push(String(m)));
    // first (and only) statSync throws — as if the file vanished mid-sweep
    const statSpy = vi.spyOn(fs, "statSync").mockImplementationOnce(() => {
      throw new Error("ENOENT: vanished mid-sweep");
    });

    const r = hygiene.sweep(dir, { now: NOW, logDir: null });

    expect(r.statFailures).toBe(1);
    expect(r.totalFiles).toBe(0);
    expect(r.error).toBeNull();
    expect(warns.length).toBe(1);
    expect(warns[0]).toContain("unreadable during scan");
    expect(statSpy.mock.calls.length).toBe(1);
  });

  it("sweep(): eviction log write fails → ONE warn, deletions still recorded (unprovable audibly)", () => {
    const dir = tmpDir("imgcache-logfail-");
    for (let i = 0; i < 3; i++) addFile(dir, `old${i}.jpg`, YESTERDAY + i * 1000);
    const logDir = tmpDir("imgcache-logdir-");

    const warns = [];
    vi.spyOn(console, "warn").mockImplementation((m) => warns.push(String(m)));
    vi.spyOn(fs, "appendFileSync").mockImplementationOnce(() => {
      throw new Error("EACCES: log dir read-only");
    });

    const r = hygiene.sweep(dir, { maxFiles: 1, now: NOW, logDir });

    // deletions happened before the log write — must stay recorded
    expect(r.deleted.length).toBe(2);
    expect(r.freedBytes).toBe(2 * 1024);
    expect(warns.some((w) => w.includes("daily log could not be written"))).toBe(true);
    expect(warns.length).toBe(1);
  });

  it("getStats(): non-ENOENT read failure warns (blind stats audible); ENOENT stays quiet", () => {
    // Force the production read path (getStats reads the file only when not vitest)
    const logDir = tmpDir("imgux-logdir-");
    const prevVitest = process.env.VITEST;
    const prevLogDir = process.env.YOY_IMAGE_UX_LOG_DIR;
    const today = telemetry._logPath().split(path.sep).pop().replace("zero-image-", "").replace(".log", "");
    // the "log file" is a DIRECTORY → readFileSync throws EISDIR (≠ ENOENT)
    fs.mkdirSync(path.join(logDir, `zero-image-${today}.log`), { recursive: true });

    const warns = [];
    vi.spyOn(console, "warn").mockImplementation((m) => warns.push(String(m)));
    try {
      process.env.YOY_IMAGE_UX_LOG_DIR = logDir;
      delete process.env.VITEST;
      const out = telemetry.getStats();
      expect(out.totalZero).toBe(0); // still fail-open: empty stats, no throw
      expect(warns.length).toBe(1);
      expect(warns[0]).toContain("zero-image log unreadable");

      // ENOENT (no log file at all) is a normal empty day → NO warn
      warns.length = 0;
      const emptyDir = tmpDir("imgux-empty-");
      process.env.YOY_IMAGE_UX_LOG_DIR = emptyDir;
      telemetry.getStats("2099-01-01");
      expect(warns.length).toBe(0);
    } finally {
      if (prevVitest === undefined) process.env.VITEST = "1";
      else process.env.VITEST = prevVitest;
      if (prevLogDir === undefined) delete process.env.YOY_IMAGE_UX_LOG_DIR;
      else process.env.YOY_IMAGE_UX_LOG_DIR = prevLogDir;
    }
  });

  it("getVisionClient(): require failure warns exactly once per process (source-pinned)", () => {
    // Module-private (no export/test seam) → structural pin, same convention
    // as the C1 no-bypass guards: assert the warn form + the null-guard that
    // bounds it to once per process.
    const src = fs.readFileSync(path.join(__dirname, "../../ai/image-enrichment.js"), "utf8");
    const fn = src.slice(src.indexOf("function getVisionClient()"));
    const body = fn.slice(0, fn.indexOf("\n}"));
    expect(body).toContain("if (_visionClient === null)"); // once-per-process guard
    expect(body).toMatch(/console\.warn\(\s*"\[ImageUX\] ⚠️ vision-client require failed/);
    expect(body).toContain("_visionClient = false;"); // degrade path unchanged
    // facade export surface unchanged by this fix
    expect(typeof facade.maybeEnrich).toBe("function");
  });

  it("resolveDocImages(): per-query error → console.warn + telemetry error + placeholder stripped", async () => {
    // main's resolver reads the Pixabay key first (no-key = by-design early
    // return, query loop never runs) — provide one so the per-query catch fires.
    const prevKey = process.env.PIXABAY_API_KEY;
    process.env.PIXABAY_API_KEY = "test-key-w351";
    const resolver = makeResolver({ searchThrows: true });
    const warns = [];
    vi.spyOn(console, "warn").mockImplementation((m) => warns.push(String(m)));
    telemetry._resetForTest();

    const out = await resolver.resolveDocImages("Report\nIMAGE_QUERY[golden retriever]\nEnd");

    // fail-closed unchanged: placeholder stripped, no image
    expect(out).not.toContain("IMAGE_QUERY[");
    expect(out).toContain("Report");
    expect(warns.length).toBe(1);
    expect(warns[0]).toContain("query resolution failed");
    // telemetry still records the reason (double surface: console + stats)
    const stats = telemetry.getStats();
    expect(stats.byReason["error"]).toBeGreaterThanOrEqual(1);
    if (prevKey === undefined) delete process.env.PIXABAY_API_KEY;
    else process.env.PIXABAY_API_KEY = prevKey;
  });

  it("sweep(): happy path stays silent — zero warns (no noise)", () => {
    const dir = tmpDir("imgcache-happy-");
    for (let i = 0; i < 5; i++) addFile(dir, `f${i}.jpg`, YESTERDAY + i * 1000);
    const warns = [];
    vi.spyOn(console, "warn").mockImplementation((m) => warns.push(String(m)));
    const r = hygiene.sweep(dir, { now: NOW, logDir: null });
    expect(r.statFailures).toBe(0);
    expect(r.error).toBeNull();
    expect(r.deleted).toEqual([]);
    expect(warns.length).toBe(0);
  });
});
