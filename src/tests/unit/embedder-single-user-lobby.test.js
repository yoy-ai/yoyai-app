/**
 * embedder-single-user-lobby.test.js — pins the single-user-first rule Boss set on 2026-11-21:
 *
 *   "YOY production code is designed for ONE user with ONE YOY. Most people will not run multiple. Every function must
 *    work fully for that one user; multiple instances are the optional case."
 *
 * THE DEFECT THIS PINS (observed live tonight): a crashed/force-quit app leaves its embedder child alive. That orphan
 * still holds the machine-wide lobby, so on relaunch the pid-liveness check says "holder is alive", the new instance
 * waits, and the user's memory sits paused for the full 15-minute TTL. Multi-instance scaffolding, punishing the
 * single-user case that is the product's standard.
 *
 * RULE: for the SAME data directory, a lock held by a different process for more than a minute cannot be legitimate —
 * nothing outside our own process may hold our memory. Reclaim it immediately.
 *
 * HERMETIC LOCK (2026-12-19, mac-noderunner-1219). LOCK_PATH is os.tmpdir()/yoy-embedder-lobby.json - the REAL
 * machine-wide lock a live YOY instance coordinates its embedder on - and the S-tests below write and delete it.
 * Run as written on a machine with YOY open, they cleared the lock the running app was holding, so the file could
 * not go into an unattended runner (the Windows tree keeps it out of its runner as a ledger skip for exactly
 * this reason). os.tmpdir() is read from the environment on every call (TMPDIR on macOS/Linux, TEMP/TMP on Windows)
 * and the module builds LOCK_PATH from nothing else, so pointing the tmp dir at a private directory BEFORE the
 * module loads isolates this one lock and changes nothing the tests assert. The tripwire below stops the file if
 * the lock ever stops following the tmp dir: a guard that cannot prove it is isolated must not run.
 */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const PRIVATE_TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-embedder-lobby-test-"));
for (const key of ["TMPDIR", "TEMP", "TMP"]) process.env[key] = PRIVATE_TMP;
process.on("exit", () => {
  try {
    fs.rmSync(PRIVATE_TMP, { recursive: true, force: true });
  } catch (_) {}
});

const MOD = path.resolve(__dirname, "../../memory/embedder-hygiene.js");
const hyg = require(MOD);
const LOCK = hyg.LOCK_PATH;
assert.ok(
  LOCK.startsWith(PRIVATE_TMP + path.sep),
  `the lobby lock must live in the private tmp dir, not the real one: ${LOCK}`,
);

function writeLock(obj) {
  fs.writeFileSync(LOCK, JSON.stringify(obj), { flag: "w" });
}
function clearLock() {
  try {
    fs.unlinkSync(LOCK);
  } catch (_) {}
}

test("S1: an orphan holding OUR data dir is reclaimed immediately, not after 15 minutes", () => {
  clearLock();
  const orphanPid = process.ppid && process.ppid > 1 ? process.ppid : 2; // alive, but definitely not us
  writeLock({
    pid: orphanPid,
    owner: "embedder-orphan",
    acquiredAt: Date.now() - 3 * 60 * 1000, // 3 min: older than the 60s floor, far below the 15 min TTL
    dataDir: "/Users/someone/YOY/data",
  });
  const res = hyg.acquireEmbedderLobby({ dataDir: "/Users/someone/YOY/data", minFreeMB: 0 });
  assert.equal(res.ok, true, "single user relaunching after a crash must not wait for the TTL");
  clearLock();
});

test("S2: a lock for a DIFFERENT data dir belongs to another instance and is respected", () => {
  clearLock();
  const otherPid = process.ppid && process.ppid > 1 ? process.ppid : 2;
  writeLock({
    pid: otherPid,
    owner: "other-instance",
    acquiredAt: Date.now() - 3 * 60 * 1000,
    dataDir: "/Users/someone/OTHER-DATA",
  });
  const res = hyg.acquireEmbedderLobby({ dataDir: "/Users/someone/YOY/data", minFreeMB: 0 });
  assert.equal(res.ok, false, "multi-instance is the optional case and must still be respected");
  assert.match(String(res.reason), /LOBBY_BUSY/);
  clearLock();
});

test("S3: a very fresh lock in our own data dir is NOT stolen (startup cannot race itself)", () => {
  clearLock();
  const otherPid = process.ppid && process.ppid > 1 ? process.ppid : 2;
  writeLock({
    pid: otherPid,
    owner: "just-started",
    acquiredAt: Date.now() - 5 * 1000, // 5s ago — could be our own sibling starting up
    dataDir: "/Users/someone/YOY/data",
  });
  const res = hyg.acquireEmbedderLobby({ dataDir: "/Users/someone/YOY/data", minFreeMB: 0 });
  assert.equal(res.ok, false);
  clearLock();
});

test("S4: a dead holder is reclaimed regardless of data dir", () => {
  clearLock();
  writeLock({
    pid: 999999, // cannot be alive
    owner: "dead",
    acquiredAt: Date.now() - 1000,
    dataDir: "/Users/someone/OTHER",
  });
  const res = hyg.acquireEmbedderLobby({ dataDir: "/Users/someone/YOY/data", minFreeMB: 0 });
  assert.equal(res.ok, true);
  clearLock();
});

test("S5: the lock records the data dir so the rule can be applied at all", () => {
  clearLock();
  const res = hyg.acquireEmbedderLobby({ dataDir: "/Users/someone/YOY/data", minFreeMB: 0 });
  assert.equal(res.ok, true);
  const onDisk = JSON.parse(fs.readFileSync(LOCK, "utf8"));
  assert.equal(onDisk.dataDir, "/Users/someone/YOY/data");
  hyg.releaseEmbedderLobby();
  clearLock();
});
