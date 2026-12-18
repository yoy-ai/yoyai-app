/**
 * W81 — video tool memory + disk hygiene.
 *
 * Three regressions locked down (all measured on the live host 2026-10-20):
 *
 *  1. DISK LEAK — every watch_video run left its tmpDir behind forever.
 *     Evidence: 9 × `yoy-video-*` dirs = 160 MB in TMPDIR; `cleanup()` existed
 *     but nothing ever called it. A ~23 MB wav per run accumulates unbounded.
 *
 *  2. RAM BLOWUP — whisper `large-v3-turbo` peaks at ~25% of 16 GB (~4 GB) per
 *     job (measured live: 25.1% MEM / 189% CPU). Two unguarded concurrent jobs
 *     push the host into swap, stall the Node event loop and truncate outbound
 *     HTTPS/SSE streams mid-token — the root cause of the leaked tool-call
 *     markup that surfaced in chat. Transcription is now single-flight.
 *
 *  3. ORPHANED TEST FILES — the old suite was `src/tests/unit/**` only, so
 *     tests parked in `src/tests/` never executed. This file lives in unit/ so
 *     the guards above are actually enforced on every run.
 */
// describe/it/expect are globals (vitest config sets globals: true)
const fs = require("fs");
const os = require("os");
const path = require("path");

// Locate the src root regardless of whether this file sits in tests/ or tests/unit/
function findSrc() {
  const candidates = [
    path.resolve(__dirname, "../../src"),
    path.resolve(__dirname, "../../../src"),
    path.resolve(process.cwd(), "src"),
  ];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, "runtime/video-understander.js"))) return c;
  }
  throw new Error("cannot locate src/ from " + __dirname);
}

const SRC = findSrc();
const SANDBOX = fs.mkdtempSync(path.join(os.tmpdir(), "w81-sandbox-"));
const ORIG_TMPDIR = process.env.TMPDIR;

// WHISPER_LOCK is resolved at module load — sandbox TMPDIR first.
process.env.TMPDIR = SANDBOX;
delete process.env.YOY_WHISPER_MAX_CONCURRENT;
const vu = require(path.join(SRC, "runtime/video-understander.js"));

function makeRunDir(name, ageMs) {
  const p = path.join(SANDBOX, name);
  fs.mkdirSync(p, { recursive: true });
  fs.writeFileSync(path.join(p, "audio.wav"), Buffer.alloc(1024));
  if (ageMs) {
    const t = new Date(Date.now() - ageMs);
    fs.utimesSync(p, t, t);
  }
  return p;
}

function runDirs() {
  return fs.readdirSync(SANDBOX).filter((n) => n.startsWith("yoy-video-"));
}

// Single owner for the suite's shared invariants. Every test below asserts
// against the same clock, so the numbers must not be re-spelled per site: a
// drifted "old" age in one test silently contradicts the TTL another test
// passes to sweepTmp().
const HOUR = 60 * 60 * 1000;
const SWEEP_TTL = 2 * HOUR; // the TTL a standard sweep runs with
const OLD_AGE = 5 * HOUR; // any dir the suite calls "old" must clear SWEEP_TTL

// Single owner for the whisper lock file: name, path and on-disk record shape
// (three sites used to derive the path and two to hand-build the JSON).
const LOCK_NAME = "yoy-video-whisper.lock";
function lockPath() {
  return path.join(SANDBOX, LOCK_NAME);
}
function writeLock(record) {
  fs.writeFileSync(lockPath(), JSON.stringify(record));
}

// Single owner for the source-shape reads below: three tests assert on the same
// file, and each used to re-derive the path inline.
const VU_SOURCE = path.join(SRC, "runtime/video-understander.js");
function readVuSource() {
  return fs.readFileSync(VU_SOURCE, "utf8");
}

// TODO(windows-variant): environment-dependent — needs Windows variant (Ivan/Jason lane)
describe.skipIf(process.platform === "win32")("W81 — video tool memory + disk hygiene", () => {
  beforeEach(() => {
    for (const n of runDirs()) fs.rmSync(path.join(SANDBOX, n), { recursive: true, force: true });
    if (fs.existsSync(lockPath())) fs.rmSync(lockPath(), { force: true });
  });

  afterEach(() => {
    process.env.TMPDIR = SANDBOX;
  });

  describe("surface", () => {
    it("exports the sweeper and lock inspector", () => {
      expect(typeof vu.sweepTmp).toBe("function");
      expect(typeof vu.whisperJobStatus).toBe("function");
    });
  });

  describe("disk hygiene", () => {
    it("removes run dirs older than the TTL", () => {
      const old1 = makeRunDir("yoy-video-oldA", OLD_AGE);
      const old2 = makeRunDir("yoy-video-oldB", OLD_AGE - HOUR);
      const fresh = makeRunDir("yoy-video-fresh", 0);
      const r = vu.sweepTmp({ maxAgeMs: SWEEP_TTL, maxDirs: 50 });
      expect(fs.existsSync(old1)).toBe(false);
      expect(fs.existsSync(old2)).toBe(false);
      expect(fs.existsSync(fresh)).toBe(true);
      expect(r.removed.length).toBe(2);
    });

    it("enforces maxDirs and keeps the newest", () => {
      const dirs = [];
      for (let i = 0; i < 6; i++) dirs.push(makeRunDir(`yoy-video-cap${i}`, 60 * 1000 * (6 - i)));
      vu.sweepTmp({ maxAgeMs: 24 * HOUR, maxDirs: 3 });
      expect(runDirs().length).toBeLessThanOrEqual(3);
      expect(fs.existsSync(dirs[0])).toBe(false);
      expect(fs.existsSync(dirs[5])).toBe(true);
    });

    it("never deletes the active run dir (keep list)", () => {
      const keep = makeRunDir("yoy-video-protected", OLD_AGE);
      makeRunDir("yoy-video-doomed", OLD_AGE);
      vu.sweepTmp({ maxAgeMs: 1, maxDirs: 2, keep: [keep] });
      expect(fs.existsSync(keep)).toBe(true);
    });

    it("skips a dir whose whisper job is still alive", () => {
      const live = makeRunDir("yoy-video-livejob", OLD_AGE);
      fs.writeFileSync(
        path.join(live, "job.json"),
        JSON.stringify({ pid: process.pid, model: "large-v3-turbo", startedAt: Date.now() }),
      );
      vu.sweepTmp({ maxAgeMs: 1, maxDirs: 1 });
      expect(fs.existsSync(live)).toBe(true);
    });

    it("is wired into understand() and reports what it reclaimed", () => {
      const src = readVuSource();
      expect(src).toMatch(/swept = sweepTmp\(\{ keep: \[tmpDir\] \}\)/);
      expect(src).toMatch(/out\.tmpSwept = \{ removed: swept\.removed\.length/);
    });
  });

  describe("whisper single-flight (RAM guard)", () => {
    it("reports no lock on a clean host", () => {
      expect(vu.whisperJobStatus()).toBeNull();
    });

    it("treats an in-flight reservation as active", () => {
      writeLock({
        runId: "aaaa1111",
        tmpDir: "/tmp/x",
        pid: null,
        startedAt: Date.now(),
        expiresAt: Date.now() + 600000,
      });
      const held = vu.whisperJobStatus();
      expect(held).toBeTruthy();
      expect(held.runId).toBe("aaaa1111");
    });

    it("reclaims a lock held by a dead pid", () => {
      writeLock({ runId: "dead0000", tmpDir: "/tmp/y", pid: 999999, startedAt: 1, expiresAt: 1 });
      expect(vu.whisperJobStatus()).toBeNull();
      expect(fs.existsSync(lockPath())).toBe(false);
    });

    it("acquires before spawn, stamps the pid, releases after (source shape)", () => {
      const src = readVuSource();
      expect(src).toMatch(/acquireWhisperLock\(lockId, tmpDir\)/);
      expect(src).toMatch(/stampWhisperLock\(lockId, pid\)/);
      expect(src).toMatch(/finally \{\s*releaseWhisperLock\(lockId\);\s*\}/);
      expect(src).toMatch(/state: "busy"/);
    });

    it("surfaces busy to the caller instead of spawning a second job", () => {
      const src = readVuSource();
      expect(src).toMatch(/if \(job\.busy\)/);
      expect(src).toMatch(/out\.busy = true/);
    });
  });

  describe("safety", () => {
    it("rejects an invalid target without throwing", async () => {
      const r = await vu.understand("not-a-url-not-a-file");
      expect(r.success).toBe(false);
    });

    it("a 6h-old dir is gone after a standard sweep", () => {
      const stale = makeRunDir("yoy-video-stale", OLD_AGE + HOUR);
      vu.sweepTmp({ maxAgeMs: SWEEP_TTL, maxDirs: 20 });
      expect(fs.existsSync(stale)).toBe(false);
    });
  });
});

// Keep the sandbox from surviving the run.
process.on("exit", () => {
  try {
    fs.rmSync(SANDBOX, { recursive: true, force: true });
  } catch (err) {
    // Exit teardown must never throw, but a survived sandbox has to be visible.
    const line = `[w81-sandbox] teardown failed for ${SANDBOX}: ${(err && err.message) || err}`;
    console.error(line.length > 200 ? line.slice(0, 200) + "\u2026" : line);
  }
  if (ORIG_TMPDIR === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = ORIG_TMPDIR;
});
