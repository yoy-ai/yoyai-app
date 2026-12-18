/**
 * U3 (2026-11-06 AME Image-UX): image cache hygiene — the persistent download
 * cache ~/YOY/.img-cache grows without bound (every delivered image is saved
 * there, 2026-10-11 Cloudflare-hotlink fix). Boss directive: cap at 200 files
 * / 150MB, evict oldest-mtime first, NEVER delete today's files (they may be
 * referenced by a just-delivered chat reply or DOCX), and log every deletion.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { createRequire } from "module";
import { mkTmpDir } from "../helpers/tmp-dir.js";

const require2 = createRequire(import.meta.url);
const hygiene = require2("../../ai/image-enrichment/cache-hygiene.js");
const fs = require2("fs");
const os = require2("os");
const path = require2("path");

// Fixed "now": local 2026-11-06 12:00. minKeepMtime = local midnight 11-06.
const NOW = new Date(2026, 10, 6, 12, 0, 0).getTime();
const YESTERDAY = new Date(2026, 10, 5, 10, 0, 0).getTime();
const TODAY_08 = new Date(2026, 10, 6, 8, 0, 0).getTime();

const tmpDir = () => mkTmpDir("imgcache-u3-");
function addFile(dir, name, mtime, bytes = 1024) {
  const p = path.join(dir, name);
  fs.writeFileSync(p, Buffer.alloc(bytes, 1));
  fs.utimesSync(p, new Date(mtime), new Date(mtime));
  return p;
}

describe("U3 cache hygiene — sweep policy", () => {
  it("under-cap cache: scans, reports totals, deletes nothing", () => {
    const dir = tmpDir();
    for (let i = 0; i < 5; i++) addFile(dir, `f${i}.jpg`, YESTERDAY + i * 1000);
    const r = hygiene.sweep(dir, {
      maxFiles: 200,
      maxBytes: 150 * 1024 * 1024,
      now: NOW,
      logDir: null, // no log expected
    });
    expect(r.totalFiles).toBe(5);
    expect(r.deleted).toEqual([]);
    expect(r.freedBytes).toBe(0);
    expect(r.error).toBeNull();
  });

  it("over MAX_FILES: evicts oldest-mtime first down to the cap", () => {
    const dir = tmpDir();
    for (let i = 0; i < 220; i++) addFile(dir, `old${String(i).padStart(3, "0")}.jpg`, YESTERDAY + i * 1000);
    const r = hygiene.sweep(dir, {
      maxFiles: 200,
      maxBytes: 150 * 1024 * 1024,
      now: NOW,
      logDir: null,
    });
    expect(r.deleted.length).toBe(20);
    expect(r.freedBytes).toBe(20 * 1024);
    // oldest deleted first, newest kept
    expect(r.deleted[0]).toContain("old000.jpg");
    expect(r.deleted[19]).toContain("old019.jpg");
    expect(fs.existsSync(path.join(dir, "old219.jpg"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "old000.jpg"))).toBe(false);
    expect(fs.readdirSync(dir).length).toBe(200);
  });

  it("over MAX_BYTES: evicts oldest until byte cap satisfied", () => {
    const dir = tmpDir();
    for (let i = 0; i < 50; i++)
      addFile(dir, `big${String(i).padStart(2, "0")}.jpg`, YESTERDAY + i * 1000, 1024 * 1024);
    const r = hygiene.sweep(dir, {
      maxFiles: 10000,
      maxBytes: 20 * 1024 * 1024,
      now: NOW,
      logDir: null,
    });
    expect(r.deleted.length).toBe(30);
    expect(r.freedBytes).toBe(30 * 1024 * 1024);
    expect(fs.readdirSync(dir).length).toBe(20);
  });

  it("today files are NEVER deleted, even when cache is over cap", () => {
    const dir = tmpDir();
    for (let i = 0; i < 8; i++) addFile(dir, `today${i}.jpg`, TODAY_08 + i * 1000);
    const r = hygiene.sweep(dir, {
      maxFiles: 5, // 8 > 5 → over cap
      maxBytes: 150,
      now: NOW,
      logDir: null,
    });
    expect(r.deleted).toEqual([]);
    expect(r.protected).toBe(8);
    expect(fs.readdirSync(dir).length).toBe(8);
    expect(r.error).toBeNull();
  });

  it("mixed cache: old files evicted, today files survive", () => {
    const dir = tmpDir();
    addFile(dir, "oldA.jpg", YESTERDAY);
    addFile(dir, "oldB.jpg", YESTERDAY + 60_000);
    addFile(dir, "oldC.jpg", YESTERDAY + 120_000);
    addFile(dir, "today1.jpg", TODAY_08);
    addFile(dir, "today2.jpg", TODAY_08 + 60_000);
    const r = hygiene.sweep(dir, {
      maxFiles: 2,
      maxBytes: 150 * 1024 * 1024,
      now: NOW,
      logDir: null,
    });
    expect(r.deleted.length).toBe(3);
    expect(fs.existsSync(path.join(dir, "oldA.jpg"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "today1.jpg"))).toBe(true);
    expect(fs.existsSync(path.join(dir, "today2.jpg"))).toBe(true);
    expect(fs.readdirSync(dir).length).toBe(2);
  });

  it("missing cache dir: clean no-op, no throw", () => {
    const r = hygiene.sweep(path.join(os.tmpdir(), "u3-does-not-exist-xyz"), {
      maxFiles: 200,
      maxBytes: 150 * 1024 * 1024,
      now: NOW,
      logDir: null,
    });
    expect(r.totalFiles).toBe(0);
    expect(r.deleted).toEqual([]);
    expect(r.error).toBeNull();
  });

  it("eviction batch is logged, listing every deleted file", () => {
    const dir = tmpDir();
    const logDir = tmpDir();
    for (let i = 0; i < 5; i++) addFile(dir, `del${i}.jpg`, YESTERDAY + i * 1000);
    const r = hygiene.sweep(dir, {
      maxFiles: 2,
      maxBytes: 150 * 1024 * 1024,
      now: NOW,
      logDir,
    });
    expect(r.deleted.length).toBe(3);
    const logPath = path.join(logDir, "cache-hygiene-2026-11-06.log");
    expect(fs.existsSync(logPath)).toBe(true);
    const log = fs.readFileSync(logPath, "utf8");
    expect(log).toContain("cache-sweep");
    expect(log).toContain("deleted=3");
    expect(log).toContain("del0.jpg");
    expect(log).toContain("del2.jpg");
    expect(log).not.toContain("del3.jpg");
  });

  // Bible §5 pin tests (2026-11-09): sweep failure paths must ANSWER, not vanish.
  describe("silent-catch answers (Bible §5)", () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("unreadable file during scan: counted in statFailures + warned once, sweep continues", () => {
      const dir = tmpDir();
      addFile(dir, "good.jpg", YESTERDAY);
      addFile(dir, "bad.jpg", YESTERDAY + 1000);
      const realStatSync = fs.statSync; // capture original BEFORE spying (same module object)
      const statSpy = vi.spyOn(fs, "statSync").mockImplementation((p, ...rest) => {
        if (String(p).endsWith("bad.jpg")) {
          const e = new Error("EACCES: permission denied");
          e.code = "EACCES";
          throw e;
        }
        return realStatSync(p, ...rest);
      });
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const r = hygiene.sweep(dir, { maxFiles: 200, maxBytes: 150 * 1024 * 1024, now: NOW, logDir: null });
      expect(statSpy).toHaveBeenCalled();
      expect(r.totalFiles).toBe(1); // bad.jpg excluded from totals
      expect(r.statFailures).toBe(1); // ...but counted, not vanished
      expect(r.error).toBeNull(); // fail-open semantics unchanged
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(String(warnSpy.mock.calls[0][0])).toContain("unreadable during scan");
    });

    it("over-cap file that cannot be deleted: counted in deleteFailures + warned once, stays on disk", () => {
      const dir = tmpDir();
      addFile(dir, "stuck.jpg", YESTERDAY);
      addFile(dir, "gone.jpg", YESTERDAY + 1000);
      const realUnlinkSync = fs.unlinkSync; // capture original BEFORE spying
      const unlinkSpy = vi.spyOn(fs, "unlinkSync").mockImplementation((p) => {
        if (String(p).endsWith("stuck.jpg")) {
          const e = new Error("EPERM: operation not permitted");
          e.code = "EPERM";
          throw e;
        }
        return realUnlinkSync(p);
      });
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const r = hygiene.sweep(dir, { maxFiles: 1, maxBytes: 150 * 1024 * 1024, now: NOW, logDir: null });
      expect(unlinkSpy).toHaveBeenCalled();
      expect(r.deleted.length).toBe(1); // gone.jpg deleted
      expect(r.deleteFailures).toBe(1); // stuck.jpg counted, kept over cap
      expect(fs.existsSync(path.join(dir, "stuck.jpg"))).toBe(true); // fail-open: not deleted
      expect(warnSpy).toHaveBeenCalled();
      expect(String(warnSpy.mock.calls[0][0])).toContain("could not be deleted");
    });

    it("eviction log write failure: counted in logFailures + warned, sweep result intact", () => {
      const dir = tmpDir();
      const logDir = tmpDir();
      for (let i = 0; i < 5; i++) addFile(dir, `del${i}.jpg`, YESTERDAY + i * 1000);
      const appendSpy = vi.spyOn(fs, "appendFileSync").mockImplementation(() => {
        throw new Error("EACCES: log dir read-only");
      });
      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      const r = hygiene.sweep(dir, { maxFiles: 2, maxBytes: 150 * 1024 * 1024, now: NOW, logDir });
      expect(appendSpy).toHaveBeenCalled();
      expect(r.deleted.length).toBe(3); // sweep itself unaffected
      expect(r.freedBytes).toBe(3 * 1024);
      expect(r.logFailures).toBe(1);
      expect(r.error).toBeNull(); // logging failure never breaks the sweep
      expect(warnSpy).toHaveBeenCalled();
      expect(String(warnSpy.mock.calls[0][0])).toContain("daily log could not be written");
    });
  });
});

describe("U3 cache hygiene — facade wiring (static)", () => {
  it("delivery path still triggers the debounced hygiene sweep", () => {
    const src = fs.readFileSync(require2.resolve("../../ai/image-enrichment.js"), "utf8");
    // same-change per C771 刀3 guard-drift union rule; no assertion flips needed.
    // [2026-11-09] re-anchored for image-enrichment silent-catch sweep (getVisionClient
    // require-failure warn; 9+/1-): both structural anchors above untouched.
    expect(src).toContain("_sweepCacheSoon(dir)");
    expect(src).toContain("image-enrichment/cache-hygiene");
  });
});

describe("cache-hygiene early-return surfacing (1394-fix)", () => {
  it("sweep(): all-stat-fail edge still surfaces statFailures + ONE warn (early return mirror)", () => {
    const fs = require("node:fs");
    const os = require("node:os");
    const path = require("node:path");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "imgcache-edge-"));
    fs.writeFileSync(path.join(dir, "gone.jpg"), "x");
    const origStat = fs.statSync;
    let calls = 0;
    fs.statSync = function (p, o) {
      calls++;
      if (calls === 1) throw new Error("ENOENT vanished");
      return origStat(p, o);
    };
    try {
      const warns = [];
      const origWarn = console.warn;
      console.warn = (m) => warns.push(String(m));
      const r = module.exports
        ? hygiene.sweep(dir, { now: 1790000000000, logDir: null })
        : hygiene.sweep(dir, { now: 1790000000000, logDir: null });
      console.warn = origWarn;
      expect(r.statFailures).toBe(1);
      expect(warns.length).toBe(1);
      expect(warns[0]).toContain("unreadable during scan");
    } finally {
      fs.statSync = origStat;
    }
  });
});
