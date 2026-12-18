/**
 * Tests: embedder-hygiene.js — RAM gate + embedder lobby (singleton lock)
 * Boss directive 2026-11-06: embedder must be bulletproof (Mac + Windows).
 * Incident evidence: 2.6→4.0GB BGE-M3 child, dual-model parallel, orphan children.
 */
"use strict";

const assert = require("node:assert"); // vitest globals:true provides test()
const fs = require("fs");
const os = require("os");
const path = require("path");

const hygiene = require("../../memory/embedder-hygiene");

// Use a temp lock path so tests never fight the real lobby
const TEST_LOCK = path.join(os.tmpdir(), `yoy-embedder-lobby-test-${process.pid}.json`);

// Single owner for lock-file teardown. ENOENT is the expected outcome (nothing
// held yet); every other code (EBUSY/EPERM/EACCES) used to vanish into one of 11
// bare `catch {}` blocks. It now emits one bounded, code-only line — no stack,
// no retry, no guard.
let lockTeardownLogged = false;
function unlinkQuiet(target) {
  try {
    fs.unlinkSync(target);
  } catch (err) {
    if (err.code !== "ENOENT" && !lockTeardownLogged) {
      lockTeardownLogged = true;
      console.error(`[embedder-hygiene.test] lock teardown failed: ${err.code || err.message}`);
    }
  }
}

function withTestLock(fn) {
  return () => {
    // swap LOCK_PATH is module-const; instead test via the real file but clean before/after
    unlinkQuiet(hygiene.LOCK_PATH);
    try {
      return fn();
    } finally {
      unlinkQuiet(hygiene.LOCK_PATH);
      unlinkQuiet(TEST_LOCK);
    }
  };
}

test("T1 — freeMemoryMB/totalMemoryMB return sane positive numbers", () => {
  const free = hygiene.freeMemoryMB();
  const total = hygiene.totalMemoryMB();
  assert.ok(free > 0, `freeMemoryMB should be > 0, got ${free}`);
  assert.ok(total >= free, `total (${total}) should be >= free (${free})`);
  assert.ok(total > 1000, "a dev machine should have >1GB total RAM");
});

test("T2 — RAM gate: shouldEmbedderStart refuses below floor, allows above", () => {
  // Floor absurdly high → must refuse with reason
  const refused = hygiene.shouldEmbedderStart({ minFreeMB: 10 * 1024 * 1024 }); // 10TB
  assert.strictEqual(refused.ok, false);
  assert.ok(/RAM_GATE/.test(refused.reason), `reason should mention RAM_GATE, got: ${refused.reason}`);
  assert.ok(typeof refused.freeMB === "number");

  // Floor of 0 → trivially allow
  const allowed = hygiene.shouldEmbedderStart({ minFreeMB: 1 });
  assert.strictEqual(allowed.ok, true);
});

test("T3 — lobby: acquire → release cycle", () => {
  unlinkQuiet(hygiene.LOCK_PATH);
  const a = hygiene.acquireEmbedderLobby({ owner: "test-t3", minFreeMB: 1 });
  assert.strictEqual(a.ok, true, `first acquire should succeed: ${a.reason || "ok"}`);
  const st = hygiene.lobbyStatus();
  assert.strictEqual(st.held, true);
  assert.strictEqual(st.owner, "test-t3");
  assert.strictEqual(st.pid, process.pid);
  const rel = hygiene.releaseEmbedderLobby();
  assert.strictEqual(rel, true);
  assert.strictEqual(hygiene.lobbyStatus().held, false);
});

test("T4 — lobby: second acquire is refused while held by live PID", () => {
  unlinkQuiet(hygiene.LOCK_PATH);
  const a = hygiene.acquireEmbedderLobby({ owner: "holder", minFreeMB: 1 });
  assert.strictEqual(a.ok, true);
  const b = hygiene.acquireEmbedderLobby({ owner: "second-comer", minFreeMB: 1 });
  assert.strictEqual(b.ok, false, "second acquire with live holder must fail");
  assert.ok(/LOBBY_BUSY/.test(b.reason), `reason should mention LOBBY_BUSY: ${b.reason}`);
  hygiene.releaseEmbedderLobby();
  const c = hygiene.acquireEmbedderLobby({ owner: "after-release", minFreeMB: 1 });
  assert.strictEqual(c.ok, true, "acquire after release must succeed");
  hygiene.releaseEmbedderLobby();
});

test("T5 — lobby: stale lock from dead PID self-heals (BUG 1: orphan/crash)", () => {
  unlinkQuiet(hygiene.LOCK_PATH);
  // Hand-write a lock owned by a PID that certainly does not exist.
  // Find a PID that is not alive: probe high IDs; on all OSes this works.
  let deadPid = 4194304; // above typical max PID on macOS (99999) & Linux default (32768/4194304)
  const lock = {
    pid: deadPid,
    owner: "crashed-embedder",
    acquiredAt: Date.now(),
    platform: os.platform(),
  };
  fs.writeFileSync(hygiene.LOCK_PATH, JSON.stringify(lock));
  // acquire must treat it as stale and take over
  const res = hygiene.acquireEmbedderLobby({ owner: "self-healer", minFreeMB: 1 });
  assert.strictEqual(res.ok, true, `stale lock (dead pid) must be reaped: ${res.reason || "ok"}`);
  hygiene.releaseEmbedderLobby();
});

test("T6 — lobby: ancient timestamp reaped even if PID string looks alive (TTL)", () => {
  unlinkQuiet(hygiene.LOCK_PATH);
  const lock = {
    pid: process.pid, // alive (us), but...
    owner: "fossil",
    acquiredAt: Date.now() - 20 * 60 * 1000, // ...20 min old > LOCK_STALE_MS(15min)
    platform: os.platform(),
  };
  fs.writeFileSync(hygiene.LOCK_PATH, JSON.stringify(lock));
  const res = hygiene.acquireEmbedderLobby({ owner: "ttl-ripper", minFreeMB: 1 });
  assert.strictEqual(res.ok, true, "20-min-old lock must be reaped by TTL");
  hygiene.releaseEmbedderLobby();
});

test("T7 — release is safe when we do NOT hold the lobby (no foreign release)", () => {
  unlinkQuiet(hygiene.LOCK_PATH);
  // foreign lock (alive PID but not us): PID 1 (init/launchd) is always alive on unix;
  // on win32 fallback: use our own pid with different owner — release checks pid match,
  // so to test foreign-hold we simulate pid=1 when on unix.
  const foreignPid = os.platform() === "win32" ? process.pid + 1000000 : 1;
  const lock = { pid: foreignPid, owner: "foreign", acquiredAt: Date.now(), platform: os.platform() };
  fs.writeFileSync(hygiene.LOCK_PATH, JSON.stringify(lock));
  const released = hygiene.releaseEmbedderLobby();
  assert.strictEqual(released, false, "must never release someone else's lock");
  // foreign still held (or stale on win32) — either way our release did nothing
  unlinkQuiet(hygiene.LOCK_PATH);
});

test("T8 — waitForEmbedderLobby resolves when lobby free (fast path)", async () => {
  unlinkQuiet(hygiene.LOCK_PATH);
  const res = await hygiene.waitForEmbedderLobby({ owner: "waiter", minFreeMB: 1, pollMs: 50, maxWaitMs: 2000 });
  assert.strictEqual(res.ok, true);
  hygiene.releaseEmbedderLobby();
});

test("T9 — waitForEmbedderWindow gives up gracefully on timeout (never hangs, never throws)", async () => {
  const res = await hygiene.waitForEmbedderWindow({ minFreeMB: 10 * 1024 * 1024, pollMs: 20, maxWaitMs: 120 });
  assert.strictEqual(res.ok, false, "must give up with ok:false, not hang");
  assert.ok(/RAM_GATE/.test(res.reason));
});

test("T10 — lock file is valid JSON with required fields (cross-platform shape)", () => {
  unlinkQuiet(hygiene.LOCK_PATH);
  hygiene.acquireEmbedderLobby({ owner: "shape-check", minFreeMB: 1 });
  const raw = fs.readFileSync(hygiene.LOCK_PATH, "utf8");
  const lock = JSON.parse(raw);
  assert.ok(Number.isInteger(lock.pid));
  assert.strictEqual(typeof lock.owner, "string");
  assert.ok(Number.isInteger(lock.acquiredAt));
  assert.ok(["darwin", "win32", "linux"].includes(lock.platform));
  hygiene.releaseEmbedderLobby();
});

// ═══ [FIX 2026-11-11 cold-start MEM:SLOW] darwin vm_stat pin ═══
// os.freemem() on darwin reports only truly-free pages (143MB measured while
// 3.6GB was reclaimable) — the boot prewarm RAM gate then blocked up to 2 min
// (MEM:SLOW semantic=121.7s in the live log). T11 pins the fix: freeMemoryMB
// must never under-report below the darwin floor while reclaimable pages exist.
test("T11 — darwin: freeMemoryMB uses vm_stat available-memory (not raw freemem)", () => {
  if (os.platform() !== "darwin") return; // vm_stat is darwin-only
  const raw = Math.floor(os.freemem() / (1024 * 1024));
  const fixed = hygiene.freeMemoryMB();
  assert.ok(fixed >= raw, `vm_stat probe must count reclaimable pages: fixed=${fixed}MB must be >= raw=${raw}MB`);
  // Reclaimable pages virtually always exist; if the machine were truly at 0
  // the raw value itself would be the answer and this still holds.
  assert.ok(fixed > 256, `expected healthy available RAM, got ${fixed}MB`);
  // Gate decision must pass with the default floor on a healthy machine.
  const gate = hygiene.shouldEmbedderStart();
  assert.ok(gate.ok === true, `default-floor gate must pass on healthy darwin: ${JSON.stringify(gate)}`);
});
