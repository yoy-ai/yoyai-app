/**
 * w1208-recent-lessons-index.test.js - [2026-12-07] the RECENT LESSONS block must not stat + read
 * every lesson file on every turn.
 *
 * Measured on the fleet (token-stats stage clock `preLLM - recallDone`, main.log `[freeze] lag`):
 * the block re-read 6,378 lesson files per turn on Ivan/Jason (3,534 on QAFlash/May). Warm, that is
 * ~0.6 s of main-thread filesystem work per turn; on the first turn after a boot it was 28-35 s of
 * frozen window (30.9 s / 27.8 s / 32.2 s on three boots), because four instances were loading
 * their models and every small sync call queued behind them. After a 2h15m idle it was 14.9 s.
 *
 * These tests pin the fix WITHOUT changing what the block says:
 *   - the emitted block is byte-identical to the pre-index algorithm (reference copy below);
 *   - a turn reads no lesson file it has already seen;
 *   - new / removed files are picked up on the very next turn;
 *   - the failure trail (counters + warn-once) is unchanged;
 *   - the boot warm builds the index off the turn path and yields to the event loop.
 *
 * [w1209 2026-12-09] The turn path never builds the index (Ivan, 14,826 lesson files after the hub
 * repair: the first turn after a boot froze the window 64.9 s and 78.9 s - `[freeze] lag 64866ms` /
 * `78920ms`, token-stats BUILD 64,944 / 78,218 ms - because the boot warm was still running and
 * ensureSync ran the whole scan inline):
 *   - a cold index with more than 300 files answers with no block on that turn and starts the
 *     warm: zero stat, zero read. A small one is still read at once (a one-shot caller keeps its block);
 *   - a burst of new files is indexed by the warm while the known entries answer;
 *   - after the reverify TTL the turn still answers from the trusted entries and does NOT re-stat
 *
 * [2026-12-18 PORT to the Mac lineage - window #1109 / #1147 / #1150] Same suite. Two Mac-specific facts, both
 * kept on purpose: the reference copy below is this tree's own builder algorithm without the index (it guards
 * the Full-details basename), and the builder keeps its R12-F002b helper shape (scan / score / select).
 * [2026-12-18, port of window #666 (c7b835781)] the reference copy's dedupe key follows the builder: at the
 * #1109 port this tree deduped on the first 40 chars of the hint alone and had not taken the window #666
 * generic-placeholder fallback; both now carry it, so "byte-identical to the builder" still means what it says.
 *     the whole dir; the warm re-verifies, and an in-place edit shows on the next turn.
 */
import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const fs = require("fs");
const cpf = require("../../runtime/sdk/context-prompt-family.js");
const lessonsIndex = require("../../runtime/sdk/recent-lessons-index.js");
const { tokenize } = require("../../runtime/sdk/multilingual-tokenizer.js");
const { getPath, getDciLearningDir } = require("../../runtime/paths.js");

const SRC = (rel) => fs.readFileSync(new URL("../../" + rel, import.meta.url), "utf8");

// ── reference: the pre-index algorithm (reads every file on every call) ──
function legacyBlock(dataDir, currentMessage) {
  const dciLearnDir = getDciLearningDir(dataDir);
  const memDir = getPath("memories", dataDir);
  const learnDirs = [dciLearnDir, memDir].filter((d) => fs.existsSync(d));
  if (learnDirs.length === 0) return "";
  const allFiles = [];
  for (const dir of learnDirs) {
    for (const f of fs.readdirSync(dir)) {
      if (f.endsWith(".md") && !cpf._isJunkLessonFile(f)) {
        allFiles.push({ path: path.join(dir, f), mtime: fs.statSync(path.join(dir, f)).mtimeMs });
      }
    }
  }
  const _queryWords = tokenize((currentMessage || "").toLowerCase().trim()).filter(
    (w) => w.length > 3 || /[\u2E80-\u9FFF\uAC00-\uD7AF]/.test(w),
  );
  const _stop = new Set([
    "that",
    "this",
    "with",
    "from",
    "your",
    "have",
    "what",
    "when",
    "where",
    "which",
    "their",
    "there",
    "about",
    "would",
    "could",
    "should",
    "please",
    "check",
    "also",
    "the",
    "and",
  ]);
  const _meaningful = _queryWords.filter((w) => !_stop.has(w));
  const scored = [];
  for (const f of allFiles) {
    const raw = fs.readFileSync(f.path, "utf8");
    if (raw.trim().length < 200) continue;
    const rawLower = raw.toLowerCase();
    let score = 0;
    for (const w of _meaningful) if (rawLower.includes(w)) score++;
    const firstLine = raw.split("\n").find((l) => l.trim() && !l.startsWith("---") && !l.startsWith("tags:")) || "";
    scored.push({ path: f.path, mtime: f.mtime, score, hint: firstLine.replace(/^#+\s*/, "").slice(0, 100) });
  }
  const seen = new Set();
  const deduped = scored.filter((s) => {
    // [2026-12-18, port of window #666 (c7b835781)] the builder's key, kept in step: a generic placeholder
    // hint is keyed per file, a specific hint by its first 40 chars (r12-f002 R12-F002b proves the behaviour).
    const generic = s.hint.trim().length < 20 || /^(?:#+\s*)?(?:failure|error|lesson|task|note)\b/i.test(s.hint.trim());
    const key = generic ? `file:${s.path}` : s.hint.slice(0, 40).toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  let selected;
  if (_meaningful.length > 0) {
    const byRelevance = [...deduped].sort((a, b) => b.score - a.score);
    const byRecency = [...deduped].sort((a, b) => b.mtime - a.mtime);
    const top = new Set();
    for (const s of byRelevance.slice(0, 3)) top.add(s.path);
    for (const s of byRecency) {
      if (top.size >= 5) break;
      top.add(s.path);
    }
    selected = deduped.filter((s) => top.has(s.path));
    selected.sort((a, b) => b.score - a.score);
  } else {
    selected = deduped.sort((a, b) => b.mtime - a.mtime).slice(0, 5);
  }
  if (selected.length === 0) return "";
  let hints = "";
  for (const f of selected) hints += "- " + f.hint + "\n";
  if (!hints.trim()) return "";
  return (
    "## RECENT LESSONS\n" +
    hints.trim() +
    '\n(Full details: read_file("' +
    dciLearnDir +
    "/" +
    (selected[0] && selected[0].path ? path.basename(selected[0].path) : "") +
    '"))'
  );
}

const body = (n) => "# Lesson number " + n + "\n\n" + "lorem ipsum dolor sit amet ".repeat(8) + "\nkeyword" + n + "\n";
let tmp, dataDir, learnDir, memDir;

function lesson(dir, name, content, mtimeSec) {
  const p = path.join(dir, name);
  fs.writeFileSync(p, content, "utf8");
  fs.utimesSync(p, mtimeSec, mtimeSec);
  return p;
}

beforeEach(() => {
  lessonsIndex.resetAll();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "w1208-"));
  dataDir = path.join(tmp, "data");
  learnDir = path.join(tmp, "learning");
  memDir = path.join(dataDir, "profile", "memories");
  fs.mkdirSync(learnDir, { recursive: true });
  fs.mkdirSync(memDir, { recursive: true });
  process.env.YOY_DCI_LEARNING_DIR = learnDir;
});

afterEach(() => {
  delete process.env.YOY_DCI_LEARNING_DIR;
  vi.restoreAllMocks();
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch (e) {
    void e;
  }
});

const dirs = () => [getDciLearningDir(dataDir), getPath("memories", dataDir)];

function seed() {
  const base = 1_700_000_000;
  lesson(learnDir, "alpha-deploy.md", body(1), base + 10);
  lesson(learnDir, "beta-rollback.md", body(2), base + 30);
  lesson(learnDir, "tiny.md", "# too short\n", base + 50); // fails the quality filter
  lesson(learnDir, "hi-abcdef1234567890.md", body(9), base + 60); // junk name: never read
  lesson(memDir, "gamma-release.md", body(3), base + 20);
  lesson(memDir, "delta-notes.md", "---\ntags: a\n---\n\n" + body(4).slice(2), base + 40);
}

const QUERIES = ["how to rollback deployment", "release notes for the deploy", "please check the latest", "lorem"];

/** Counts sync AND async fs calls (delegating to the real ones). .md reads = lesson reads. */
function countingFs() {
  const c = { read: new Map(), stat: 0, readdir: 0 };
  const rRead = fs.readFileSync;
  const rStat = fs.statSync;
  const rDir = fs.readdirSync;
  vi.spyOn(fs, "readFileSync").mockImplementation((...a) => {
    const k = String(a[0]);
    c.read.set(k, (c.read.get(k) || 0) + 1);
    return rRead.apply(fs, a);
  });
  vi.spyOn(fs, "statSync").mockImplementation((...a) => {
    c.stat++;
    return rStat.apply(fs, a);
  });
  vi.spyOn(fs, "readdirSync").mockImplementation((...a) => {
    c.readdir++;
    return rDir.apply(fs, a);
  });
  // [w1209] the warm reads through fs.promises - counted the same way
  const fsp = fs.promises;
  const rReadAsync = fsp.readFile.bind(fsp);
  const rStatAsync = fsp.stat.bind(fsp);
  vi.spyOn(fsp, "readFile").mockImplementation((...a) => {
    const k = String(a[0]);
    c.read.set(k, (c.read.get(k) || 0) + 1);
    return rReadAsync(...a);
  });
  vi.spyOn(fsp, "stat").mockImplementation((...a) => {
    c.stat++;
    return rStatAsync(...a);
  });
  c.mdReads = () => [...c.read.entries()].filter(([k]) => k.endsWith(".md")).flatMap(([k, n]) => new Array(n).fill(k));
  return c;
}

describe("w1208 recent-lessons-index", () => {
  test("P1: the block is byte-identical to the pre-index algorithm - warm call and cached call", async () => {
    seed();
    await cpf.prewarmRecentLessons(dataDir);
    for (const q of QUERIES) {
      const want = legacyBlock(dataDir, q);
      expect(want).toContain("## RECENT LESSONS");
      expect(cpf._buildRecentLessonsBlock(dataDir, q)).toBe(want); // first call builds the index
      expect(cpf._buildRecentLessonsBlock(dataDir, q)).toBe(want); // second call is served from it
    }
    expect(legacyBlock(dataDir, "how to rollback deployment")).toContain("Lesson number 2");
  });

  test("P1b: a big cold index is never built on the turn path - the first turn reads nothing and starts the warm", async () => {
    const info = vi.spyOn(console, "log").mockImplementation(() => {});
    const cap = lessonsIndex.__ttl.SYNC_COLD_READ_CAP;
    for (let i = 0; i < cap + 1; i++)
      lesson(learnDir, "cold-" + String(i).padStart(4, "0") + ".md", body(i), 1_700_000_000 + i);
    const c = countingFs();
    expect(cpf._buildRecentLessonsBlock(dataDir, "lorem")).toBe(""); // nothing indexed yet: no block, no stall
    expect(c.mdReads()).toEqual([]);
    expect(c.stat).toBe(0);
    expect(c.readdir).toBe(2); // the two listings are the whole cost of that turn
    expect(lessonsIndex.stats(dirs())).toMatchObject({
      ready: false,
      entries: 0,
      warming: true,
      served: 1,
      deferred: { cold: 1 },
    });
    expect(await cpf.prewarmRecentLessons(dataDir)).toBe(cap + 1); // joins the flight the turn started
    expect(lessonsIndex.stats(dirs())).toMatchObject({ ready: true, warming: false });
    vi.restoreAllMocks();
    expect(cpf._buildRecentLessonsBlock(dataDir, "lorem")).toBe(legacyBlock(dataDir, "lorem"));
    expect(info.mock.calls.map((w) => String(w[0])).filter((l) => l.includes("[lessons-index]"))).toEqual([
      "[lessons-index] index cold on this turn with " +
        (cap + 1) +
        " lesson files (the turn path reads at most " +
        cap +
        " inline): the RECENT LESSONS block is empty here, the files are indexed off the turn path (warm started)",
      expect.stringMatching(/^\[lessons-index\] warm done: \d+ entries in \d+ ms$/),
    ]);
  });

  test("P1c: a small cold index is still read at once - a one-shot caller keeps its block", () => {
    seed();
    const info = vi.spyOn(console, "log").mockImplementation(() => {});
    const want = legacyBlock(dataDir, "rollback");
    const c = countingFs();
    expect(cpf._buildRecentLessonsBlock(dataDir, "rollback")).toBe(want); // byte-identical on the very first call
    expect(c.mdReads()).toHaveLength(5);
    expect(c.stat).toBe(5);
    expect(c.readdir).toBe(2);
    expect(lessonsIndex.stats(dirs())).toMatchObject({ ready: true, entries: 5, warming: false, deferred: {} });
    expect(cpf._buildRecentLessonsBlock(dataDir, "rollback")).toBe(want);
    expect(info).not.toHaveBeenCalled(); // nothing was deferred, so nothing to report
  });

  test("P2: a turn reads no lesson file it has already seen - zero readFileSync, zero statSync", async () => {
    seed();
    await cpf.prewarmRecentLessons(dataDir); // builds the index off the turn path
    const want = legacyBlock(dataDir, "rollback deployment"); // reference read BEFORE counting
    const c = countingFs();
    const out = cpf._buildRecentLessonsBlock(dataDir, "rollback deployment");
    expect(out).toBe(want);
    expect(c.mdReads()).toEqual([]);
    expect(c.stat).toBe(0);
    expect(c.readdir).toBe(2); // one listing per lesson dir, nothing else
  });

  test("P3: the index build reads each real lesson exactly once and never reads junk", async () => {
    seed();
    const c = countingFs();
    await cpf.prewarmRecentLessons(dataDir);
    expect(c.stat).toBe(5); // one stat per real lesson, none for the junk name
    expect(
      c
        .mdReads()
        .map((k) => path.basename(k))
        .sort(),
    ).toEqual(["alpha-deploy.md", "beta-rollback.md", "delta-notes.md", "gamma-release.md", "tiny.md"]);
  });

  test("P4: a new lesson is picked up on the next turn with exactly one read; a removed one is dropped", async () => {
    seed();
    await cpf.prewarmRecentLessons(dataDir);
    const before = cpf._buildRecentLessonsBlock(dataDir, "rollback");
    const c = countingFs();
    const added = lesson(learnDir, "epsilon-freshest.md", body(5), 1_760_000_000);
    const after = cpf._buildRecentLessonsBlock(dataDir, "rollback");
    expect(after).not.toBe(before);
    vi.restoreAllMocks();
    expect(after).toBe(legacyBlock(dataDir, "rollback"));
    expect(c.mdReads()).toEqual([added]);
    expect(cpf._buildRecentLessonsBlock(dataDir, "rollback")).toBe(after);
    fs.unlinkSync(added);
    expect(cpf._buildRecentLessonsBlock(dataDir, "rollback")).toBe(before);
  });

  test("P4b: a burst of new files is not read on the turn path - the known entries answer, the warm indexes the rest", async () => {
    seed();
    await cpf.prewarmRecentLessons(dataDir);
    const before = cpf._buildRecentLessonsBlock(dataDir, "rollback");
    for (let i = 0; i < lessonsIndex.__ttl.SYNC_NEW_READ_CAP + 5; i++)
      lesson(learnDir, "burst-" + String(i).padStart(3, "0") + ".md", body(20 + i), 1_780_000_000 + i);
    const c = countingFs();
    expect(cpf._buildRecentLessonsBlock(dataDir, "rollback")).toBe(before); // answered from the index
    expect(c.mdReads()).toEqual([]); // not one of the 25 new files was read to answer it
    expect(c.stat).toBe(0);
    expect(lessonsIndex.stats(dirs())).toMatchObject({ deferred: { burst: 1 }, warming: true });
    vi.restoreAllMocks();
    expect(await cpf.prewarmRecentLessons(dataDir)).toBe(lessonsIndex.__ttl.SYNC_NEW_READ_CAP + 10); // joins the flight
    expect(cpf._buildRecentLessonsBlock(dataDir, "lorem")).toBe(legacyBlock(dataDir, "lorem"));
  });

  test("P5: an in-place edit is trusted until the reverify TTL passes; the re-verify then runs off the turn path", async () => {
    seed();
    await cpf.prewarmRecentLessons(dataDir);
    const first = cpf._buildRecentLessonsBlock(dataDir, "rollback");
    const edited = path.join(learnDir, "alpha-deploy.md");
    lesson(learnDir, "alpha-deploy.md", "# Alpha edited title\n\n" + body(1).slice(2) + "rollback\n", 1_700_000_011);
    expect(cpf._buildRecentLessonsBlock(dataDir, "rollback")).toBe(first); // still trusted
    lessonsIndex.__setVerifiedAt(dirs(), Date.now() - lessonsIndex.__ttl.SYNC_REVERIFY_TTL_MS - 1);
    const c = countingFs();
    expect(cpf._buildRecentLessonsBlock(dataDir, "rollback")).toBe(first); // the stale index still answers...
    expect(c.stat).toBe(0); // ...and the turn does NOT re-stat every lesson file to do it
    expect(lessonsIndex.stats(dirs())).toMatchObject({ deferred: { stale: 1 }, warming: true });
    await cpf.prewarmRecentLessons(dataDir); // joins the re-verify the turn started
    vi.restoreAllMocks();
    expect(c.mdReads()).toEqual([edited]); // the warm re-read only the file that moved
    const reverified = cpf._buildRecentLessonsBlock(dataDir, "rollback");
    expect(reverified).toBe(legacyBlock(dataDir, "rollback"));
    expect(reverified).not.toBe(first);
  });

  test("P6: the boot warm builds the index off the turn path - the first turn then reads nothing", async () => {
    seed();
    const n = await cpf.prewarmRecentLessons(dataDir);
    expect(n).toBe(5); // 6 files on disk, one is junk
    const want = legacyBlock(dataDir, "rollback");
    const c = countingFs();
    expect(cpf._buildRecentLessonsBlock(dataDir, "rollback")).toBe(want);
    expect(c.mdReads()).toEqual([]);
    expect(c.stat).toBe(0);
    vi.restoreAllMocks();
    // a file created AFTER the warm is still found by the next turn, with one read
    const late = lesson(memDir, "zeta-late.md", body(6), 1_770_000_000);
    const want2 = legacyBlock(dataDir, "release");
    const c2 = countingFs();
    expect(cpf._buildRecentLessonsBlock(dataDir, "release")).toBe(want2);
    expect(c2.mdReads()).toEqual([late]);
  });

  test("P7: the warm yields to the event loop - a 300-file warm never blocks a 5ms timer for long", async () => {
    for (let i = 0; i < 300; i++)
      lesson(learnDir, "bulk-" + String(i).padStart(4, "0") + ".md", body(i), 1_700_000_000 + i);
    let maxGap = 0;
    let last = Date.now();
    const timer = setInterval(() => {
      const n = Date.now();
      maxGap = Math.max(maxGap, n - last);
      last = n;
    }, 5);
    try {
      await cpf.prewarmRecentLessons(dataDir);
    } finally {
      clearInterval(timer);
    }
    expect(maxGap).toBeLessThan(250);
  });

  test("P8: failure trail is unchanged - an unreadable dir is counted on every attempt, block stays fail-open", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(fs, "readdirSync").mockImplementation(() => {
      throw new Error("EACCES scan");
    });
    // [w1209] the turn path hands a cold index to the warm - keep the warm on the same broken dirs
    vi.spyOn(fs.promises, "readdir").mockRejectedValue(new Error("EACCES scan"));
    const before = cpf.lessonsScanFailures.dir;
    for (let i = 0; i < 3; i++) expect(cpf._buildRecentLessonsBlock(dataDir, "anything")).toBe("");
    expect(cpf.lessonsScanFailures.dir).toBe(before + 6); // 2 dirs x 3 turns - never cached as "fine"
    expect(await cpf.prewarmRecentLessons(dataDir)).toBe(0); // the one warm the first turn started
    expect(cpf.lessonsScanFailures.dir).toBe(before + 8); // its own 2 failures are counted too
    expect(cpf._buildRecentLessonsBlock(dataDir, "anything")).toBe(""); // still fail-open, never a stall
    expect(warn).toHaveBeenCalledTimes(2); // warn-once PER DIR
    for (const w of warn.mock.calls) expect(String(w[0])).toContain("fail-open by design");
  });

  test("P9: source pins - the per-turn read is gone from the builder, the warm is armed at boot", () => {
    const cpfSrc = SRC("runtime/sdk/context-prompt-family.js");
    expect(cpfSrc).not.toContain('const raw = fs.readFileSync(f.path, "utf8");');
    expect(cpfSrc).toContain("lessonsIndex.ensureSync(learnDirs, {");
    expect(cpfSrc.split("catch (_) {}").length - 1).toBe(0); // w1110-1707 L6 contract holds
    expect(cpfSrc).toContain("_isJunkLessonFile(f)");
    expect(cpfSrc).toContain('_warnLessonsScanOnce("dir", dir, e)');
    expect(cpfSrc).toContain('_warnLessonsScanOnce("file", f.path, e)');
    const initSrc = SRC("init-subsystems.js");
    expect(initSrc).toContain("_armLessonsIndexPrewarm();");
    expect(initSrc).toContain("function _armLessonsIndexPrewarm()");
    expect(initSrc).toContain('require("./runtime/sdk/context-prompt-family")');
    expect(typeof cpf.prewarmRecentLessons).toBe("function");
  });
});
