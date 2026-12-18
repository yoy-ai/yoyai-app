/**
 * laneb-session-bridge-silent-catch.test.js — Lane B §5 pin tests (2026-11-09)
 *
 * Pins the disk-hygiene silent-catch fix in src/tools/session-bridge.js:
 *   • pruneClones NEVER throws and ALWAYS returns { ok: true, removed } (fail-open pinned)
 *   • rmSync failure on a stale clone → counter pruneRemoveFailed++, warn-once, sweep continues
 *   • whole-sweep readdir failure → counter pruneSweepFailed++, warn-once, still { ok: true }
 *   • stat failure on a clone dir → counter pruneStatSkipped++, warn-once, dir skipped
 *   • happy path → zero visibility tax (no counters, no warn)
 *   • dirSize dead code deleted → module surface has no dirSize export
 *
 * Plain CommonJS harness (same style as session-bridge_test.js).
 * Run: node src/tests/unit/laneb-session-bridge-silent-catch.test.js
 */

const fs = require("fs");
const path = require("path");
const assert = require("assert");

const sb = require("../../tools/session-bridge");
const { mkTmpDir: mkTmp } = require("../helpers/tmp-dir.js");

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed++;
      console.log(`  ✓ ${name}`);
    })
    .catch((e) => {
      failed++;
      failures.push({ name, error: e });
      console.log(`  ✗ ${name}\n      ${e && e.message}`);
    });
}

// Capture console.warn per-test while keeping process output clean.
let warns = [];
const origWarn = console.warn;
function silenceWarn() {
  warns = [];
  console.warn = (...a) => warns.push(a.join(" "));
}
function restoreWarn() {
  console.warn = origWarn;
}

// [debt t8 2026-11-14] Single owner for the warn-capture protocol. Five tests
// hand-rolled the same silence -> try -> restore dance, and two of them picked
// OPPOSITE cleanup orders (restoreWarn-then-chmod vs statSync-restore-then-
// restoreWarn), so a throwing cleanup left console.warn patched for every later
// test in the file. fn() runs silenced, cleanup runs, then the patch is undone.
function captureWarns(fn, cleanup) {
  silenceWarn();
  try {
    return fn();
  } finally {
    try {
      if (cleanup) cleanup();
    } finally {
      restoreWarn();
    }
  }
}

(async () => {
  console.log("laneb-session-bridge-silent-catch pin tests\n");

  // ── 1. rmSync failure: stale clone stuck on disk → counted + warn-once + fail-open ──
  await test("pruneClones: rmSync failure counts pruneRemoveFailed, warns once, still ok:true", () => {
    sb.__laneBResetForTest();
    const root = mkTmp("sb-rmfail-");
    const stale = path.join(root, "chrome-profile-stuck");
    fs.mkdirSync(stale, { recursive: true });
    const tenDaysAgo = (Date.now() - 10 * 86400_000) / 1000;
    fs.utimesSync(stale, tenDaysAgo, tenDaysAgo);

    // Make rmSync fail: chmod root read-only. On POSIX rmSync inside a
    // read-only parent cannot unlink entries → throws EACCES/EPERM.
    fs.chmodSync(root, 0o555);
    // chmod back inside the cleanup hook so the asserts below can read the dir.
    const r = captureWarns(
      () => sb.pruneClones(root, 7),
      () => fs.chmodSync(root, 0o755),
    );

    // FAIL-OPEN PIN: never throws, always ok:true, removed is an array.
    assert.strictEqual(r.ok, true, "fail-open broken: ok must stay true");
    assert.ok(Array.isArray(r.removed), "removed must stay an array");
    // The stuck dir is still on disk — silently in the old world.
    assert.ok(fs.existsSync(stale), "test setup: stale dir should still exist");
    // NEW: the failure is now visible.
    assert.ok(
      sb.__laneBCounters.pruneRemoveFailed >= 1,
      `pruneRemoveFailed counter must increment (got ${sb.__laneBCounters.pruneRemoveFailed})`,
    );
    assert.ok(
      warns.some((w) => w.includes("failed to remove stale clone")),
      "expected warn-once line",
    );
    // warn-ONCE: a second identical failure must not re-warn.
    sb.__laneBResetForTest();
    fs.chmodSync(root, 0o555);
    captureWarns(
      () => {
        sb.pruneClones(root, 7);
        sb.pruneClones(root, 7);
      },
      () => fs.chmodSync(root, 0o755),
    );
    const hygieneWarns = warns.filter((w) => w.includes("session-bridge"));
    assert.strictEqual(hygieneWarns.length, 1, `warn must fire exactly once per process (got ${hygieneWarns.length})`);
    assert.ok(sb.__laneBCounters.pruneRemoveFailed >= 2, "counter keeps counting after warn-once fires");
    fs.rmSync(root, { recursive: true, force: true });
  });

  // ── 2. whole-sweep failure: readdir throws → nothing pruned → counted + warn + ok:true ──
  await test("pruneClones: unreadable root counts pruneSweepFailed and still returns ok:true", () => {
    sb.__laneBResetForTest();
    // existsSync passes for a path that EXISTS as a file? No — rootDir must be a
    // dir for readdirSync. Use a deleted-after-check trick: pass a root that is
    // a regular FILE → existsSync true, readdirSync throws ENOTDIR.
    const fakeRoot = path.join(mkTmp("sb-sweep-"), "not-a-dir");
    fs.writeFileSync(fakeRoot, "i am a file");
    const r = captureWarns(() => sb.pruneClones(fakeRoot, 7));
    assert.strictEqual(r.ok, true, "fail-open broken: ok must stay true");
    assert.deepStrictEqual(r.removed, [], "nothing pruned on sweep failure");
    assert.strictEqual(sb.__laneBCounters.pruneSweepFailed, 1, "pruneSweepFailed counter must be 1");
    assert.ok(
      warns.some((w) => w.includes("clone sweep failed")),
      "expected sweep warn line",
    );
  });

  // ── 3. stat failure: clone dir un-stat-able → skip + count + warn ──
  // (statSync failure is not portable to trigger with real FS state — a broken
  // symlink is filtered out by the `!e.isDirectory()` dirent guard before
  // statSync runs — so we stub the fs boundary for exactly one path, same
  // convention as the docimages fsOverride / batch-4 https.request stubs.)
  await test("pruneClones: stat failure on clone dir counts pruneStatSkipped, dir never ages out", () => {
    sb.__laneBResetForTest();
    const root = mkTmp("sb-stat-");
    const ghost = path.join(root, "chrome-profile-ghost");
    fs.mkdirSync(ghost, { recursive: true });
    const tenDaysAgo = (Date.now() - 10 * 86400_000) / 1000;
    fs.utimesSync(ghost, tenDaysAgo, tenDaysAgo);
    const realStatSync = fs.statSync;
    fs.statSync = (p, ...rest) => {
      if (typeof p === "string" && p.includes("chrome-profile-ghost")) {
        throw new Error("EIO: simulated stat race");
      }
      return realStatSync(p, ...rest);
    };
    const r = captureWarns(
      () => sb.pruneClones(root, 7),
      () => {
        fs.statSync = realStatSync;
      },
    );
    assert.strictEqual(r.ok, true, "fail-open broken");
    assert.deepStrictEqual(r.removed, [], "un-stat-able dir must be skipped, not removed");
    assert.ok(fs.existsSync(ghost), "ghost dir still on disk — it can never age out, that must be visible");
    assert.strictEqual(sb.__laneBCounters.pruneStatSkipped, 1, "pruneStatSkipped must be exactly 1");
    assert.ok(
      warns.some((w) => w.includes("not stat-able")),
      "expected stat-skip warn line",
    );
    fs.rmSync(root, { recursive: true, force: true });
  });

  // ── 4. happy path: zero visibility tax ──
  await test("pruneClones happy path: no counters, no warn (zero visibility tax)", () => {
    sb.__laneBResetForTest();
    const root = mkTmp("sb-happy-");
    const stale = path.join(root, "chrome-profile-old");
    const fresh = path.join(root, "chrome-profile-new");
    fs.mkdirSync(stale, { recursive: true });
    fs.mkdirSync(fresh, { recursive: true });
    const tenDaysAgo = (Date.now() - 10 * 86400_000) / 1000;
    fs.utimesSync(stale, tenDaysAgo, tenDaysAgo);
    const r = captureWarns(() => sb.pruneClones(root, 7));
    assert.strictEqual(r.ok, true);
    assert.ok(r.removed.includes("chrome-profile-old"), "stale clone removed on happy path");
    assert.ok(fs.existsSync(fresh), "fresh clone kept");
    assert.strictEqual(sb.__laneBCounters.pruneStatSkipped, 0, "no stat counter on happy path");
    assert.strictEqual(sb.__laneBCounters.pruneRemoveFailed, 0, "no rm counter on happy path");
    assert.strictEqual(sb.__laneBCounters.pruneSweepFailed, 0, "no sweep counter on happy path");
    assert.strictEqual(warns.length, 0, "no warn on happy path");
    fs.rmSync(root, { recursive: true, force: true });
  });

  // ── 5. dirSize dead code deleted ──
  await test("dirSize dead code (zero callers, 4 EMPTY catches) is gone from the module surface", () => {
    assert.strictEqual(sb.dirSize, undefined, "dirSize must not be exported");
  });

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) {
    failures.forEach((f) => console.log(`FAIL: ${f.name}: ${f.error && f.error.stack}`));
    // Hard exit removed (2026-11-14): throwing is unsafe here -- the harness is a
    // top-level async IIFE, so a rethrow becomes an unhandled rejection and drops
    // the "N passed, M failed" summary. process.exitCode keeps the CI failure
    // signal (non-zero exit) without truncating buffered stdout during a hard exit.
    process.exitCode = 1;
  }
})();
