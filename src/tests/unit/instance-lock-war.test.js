/**
 * Instance Lock War — regression tests (boot-grace + heartbeat no-steal)
 * Covers commit f38b13b3 fixes:
 *   Fix 1 (acquireInstanceLock): live PID holding a lock written <90s ago is a
 *          booting instance — stand down (return false, don't unlink). Only steal
 *          when owner is dead or lock is old (>90s) and port not answering.
 *   Fix 2 (_heartbeatInstanceLock): heartbeat NEVER overwrites a lock owned by a
 *          live process — duplicate exits gracefully (app.quit). Only reclaims
 *          when recorded owner is dead.
 * Test strategy: extract the two functions from src/main.js source, run them in
 * a sandbox with shadowed fs/app against real live/dead PIDs in a temp dir.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn, spawnSync } = require("child_process");

// [PASS3-POSIX] POSIX-only helpers (sleep binary, bash -c) — win32 skips.
// [FIX T-009] Windows coverage gap: these tests were skipped on win32 because the
// helpers relied on the POSIX sleep binary and bash -c. Both are replaced with
// Node-native equivalents below, so the lock logic is covered on every platform.
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
const IS_POSIX = process.platform !== "win32";

const MAIN_SRC = fs.readFileSync(path.join(__dirname, "../../main/instance-lock.js"), "utf8");

// ── Source extraction ──────────────────────────────────────────────────────
function extractFunction(name) {
  const start = MAIN_SRC.indexOf(`function ${name}(`);
  if (start === -1) throw new Error(`function ${name} not found in main.js`);
  let i = MAIN_SRC.indexOf("{", start),
    depth = 0,
    end = -1;
  for (; i < MAIN_SRC.length; i++) {
    if (MAIN_SRC[i] === "{") depth++;
    else if (MAIN_SRC[i] === "}") {
      depth--;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  if (end === -1) throw new Error(`unbalanced braces for ${name}`);
  return MAIN_SRC.slice(start, end);
}

function runExtracted(fnName, ctx) {
  const src = extractFunction(fnName);
  const keys = Object.keys(ctx);
  const vals = keys.map((k) => ctx[k]);
  return new Function(...keys, `"use strict"; return (${src});`)(...vals);
}

// ── Real PID helpers ───────────────────────────────────────────────────────
function spawnLivePid() {
  // [FIX T-009] was spawn("sleep", ["30"]) - no sleep binary on Windows.
  const child = spawn(process.execPath, ["-e", "setTimeout(function(){},30000)"], { stdio: "ignore" });
  child.unref();
  for (let i = 0; i < 200; i++) {
    try {
      process.kill(child.pid, 0);
      return child.pid;
    } catch (_) {
      console.debug(`[spawnLivePid] pid ${child.pid} not live (attempt ${i + 1}/200)`);
    }
    sleepSync(20);
  }
  throw new Error("failed to spawn live pid");
}
function deadPid() {
  // Zombies still respond to kill(pid,0) on macOS — a spawned+unref'd child is
  // NOT reaped, so it lingers as <defunct> and kill(0) still "succeeds".
  // Use execSync bash (waited + reaped via libuv) so the recorded PID is
  // genuinely gone from the process table.
  for (let attempt = 0; attempt < 5; attempt++) {
    const pidFile = path.join(os.tmpdir(), "lockwar-dead-" + process.pid + "-" + Date.now() + "-" + attempt);
    // [FIX T-009] was execSync(bash -c echo-pid) - no bash on Windows.
    // spawnSync waits for the child, so the PID is genuinely gone from the table.
    const r = spawnSync(process.execPath, ["-e", "process.stdout.write(String(process.pid))"], {
      timeout: 120000,
      encoding: "utf8",
    });
    const pid = parseInt(String(r.stdout || "").trim(), 10);
    if (!Number.isFinite(pid)) continue;
    try {
      process.kill(pid, 0);
    } catch (_) {
      return pid;
    } // confirmed dead
  }
  throw new Error("could not obtain a confirmed-dead PID");
}

// killLive is the single owner for SIGKILL teardown: ESRCH (child already gone)
// is expected and quiet, anything else is logged below — never swallowed.
function killLive(pid) {
  try {
    process.kill(pid, "SIGKILL");
  } catch (e) {
    if (!e || e.code !== "ESRCH") console.warn("lockwar teardown: kill(" + pid + ") failed:", e && e.message);
  }
}

let tmpDir,
  lockFile,
  MY_PID = 54321;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lockwar-"));
  lockFile = path.join(tmpDir, "instance.lock");
});

afterEach(() => {
  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch (_) {
    console.warn("[lockwar] tmpdir teardown failed:", _.message);
  } // best-effort tmpdir teardown — logged, not silent
});

// ── ctx factory (shadowed fs records lock mutations) ───────────────────────
function mkCtx() {
  const calls = { quit: 0, unlinks: [], writes: [] };
  const realFs = {
    existsSync: (p) => fs.existsSync(p),
    readFileSync: (p, ...a) => fs.readFileSync(p, ...a),
    // [p51] heartbeat recovery now re-ensures the lock dir before its write —
    // pass through (no shadow record needed: mkdir is idempotent, not a mutation
    // the war assertions count).
    mkdirSync: (p, ...a) => fs.mkdirSync(p, ...a),
    writeFileSync: (p, c) => {
      if (p === lockFile) calls.writes.push(c);
      fs.writeFileSync(p, c);
    },
    unlinkSync: (p) => {
      if (p === lockFile) calls.unlinks.push(p);
      try {
        fs.unlinkSync(p);
      } catch (_) {
        console.warn("[lockwar] shadow unlink failed:", _.message);
      } // best-effort unlink in shadow fs — logged, not silent
    },
  };
  const ctx = {
    fs: realFs,
    process: { kill: (pid, sig) => process.kill(pid, sig) },
    console: { log: () => {}, warn: () => {}, error: () => {} },
    // [p35 re-anchor, #1763 / 9454c5e13] instance-lock.js console trails were routed
    // through runtime/logger — extracted bodies now reference module-scope `logger`.
    // Shadow it (no-op) so the sandbox supplies every free variable the body touches.
    // Trails are diagnostics only: behavioural assertions below are unchanged.
    logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
    Date,
    Number,
    JSON,
    Math,
    require: (id) => require(id),
    // [p51] heartbeat recovery writes go through the _writeRecoveredLock owner —
    // extract it from the SAME source so the sandbox runs the real implementation,
    // never a hand-copy (the dedup this file guards against).
    _instanceLockDir: path.dirname(lockFile),
    app: {
      quit: () => {
        calls.quit++;
      },
    },
    setTimeout,
    clearInterval: () => {},
    HQ_CONFIG: null,
    _instanceLockFile: lockFile,
    _instanceLockFd: 42,
    _instanceLockPid: MY_PID,
    calls,
  };
  // [p51] wire the recovery-write owner from the SAME source — the sandbox runs
  // the real implementation, never a hand-copy (the dedup this file guards against).
  ctx._writeRecoveredLock = runExtracted("_writeRecoveredLock", ctx);
  return ctx;
}

describe("Fix 1 — acquireInstanceLock boot-grace (no steal from booting instance)", () => {
  test("live PID + lock written 10s ago → STAND DOWN (return false, lock untouched)", () => {
    const live = spawnLivePid();
    fs.writeFileSync(lockFile, JSON.stringify({ pid: live, ts: Date.now() - 10_000, port: null }));
    const ctx = mkCtx();
    const fn = runExtracted("acquireInstanceLock", ctx);
    const acquired = fn();
    expect(acquired).toBe(false);
    expect(ctx.calls.unlinks).toHaveLength(0);
    expect(fs.existsSync(lockFile)).toBe(true);
    killLive(live);
  });

  test("live PID + lock written 120s ago + no port → recycled PID → STEALS (unlinks)", () => {
    const live = spawnLivePid();
    fs.writeFileSync(lockFile, JSON.stringify({ pid: live, ts: Date.now() - 120_000, port: null }));
    const ctx = mkCtx();
    const fn = runExtracted("acquireInstanceLock", ctx);
    fn();
    // Lock-war contract: stale/recycled lock was STOLEN (unlinked once).
    // After stealing, acquireInstanceLock proceeds to normal acquisition and
    // re-creates the lock owned by THIS instance — that is correct behavior.
    expect(ctx.calls.unlinks).toHaveLength(1);
    if (fs.existsSync(lockFile)) {
      const owner = JSON.parse(fs.readFileSync(lockFile, "utf8"));
      expect(owner.pid).toBe(MY_PID); // re-acquired by us, not the dead-lock holder
    }
    killLive(live);
  });

  test("legacy raw-PID lock format (no JSON) still parsed without throw", () => {
    const live = spawnLivePid();
    fs.writeFileSync(lockFile, String(live));
    const ctx = mkCtx();
    const fn = runExtracted("acquireInstanceLock", ctx);
    expect(() => fn()).not.toThrow();
    killLive(live);
  });

  test("dead owner PID → stale lock removed (classic reclaim path intact)", () => {
    const gone = deadPid();
    fs.writeFileSync(lockFile, JSON.stringify({ pid: gone, ts: Date.now() - 5_000, port: null }));
    const ctx = mkCtx();
    const fn = runExtracted("acquireInstanceLock", ctx);
    fn();
    expect(ctx.calls.unlinks).toHaveLength(1);
  });
});

describe("Fix 2 — _heartbeatInstanceLock no-war (duplicate exits, never fights)", () => {
  test("lock owned by LIVE pid → duplicate EXITS GRACEFULLY, lock NOT overwritten", () => {
    const live = spawnLivePid();
    fs.writeFileSync(lockFile, JSON.stringify({ pid: live, ts: Date.now() }));
    const ctx = mkCtx();
    const fn = runExtracted("_heartbeatInstanceLock", ctx);
    fn();
    expect(ctx.calls.quit).toBe(1);
    expect(ctx.calls.writes).toHaveLength(0);
    expect(JSON.parse(fs.readFileSync(lockFile, "utf8")).pid).toBe(live);
    killLive(live);
  });

  test("lock owned by DEAD pid → heartbeat RECLAIMS (writes own pid + recovered flag)", () => {
    const gone = deadPid();
    fs.writeFileSync(lockFile, JSON.stringify({ pid: gone, ts: Date.now() }));
    const ctx = mkCtx();
    const fn = runExtracted("_heartbeatInstanceLock", ctx);
    fn();
    expect(ctx.calls.writes).toHaveLength(1);
    const reclaimed = JSON.parse(fs.readFileSync(lockFile, "utf8"));
    expect(reclaimed.pid).toBe(MY_PID);
    expect(reclaimed.recovered).toBe(true);
    expect(ctx.calls.quit).toBe(0);
  });

  test("lock file vanished while running → heartbeat recreates it (recovery path)", () => {
    const ctx = mkCtx();
    const fn = runExtracted("_heartbeatInstanceLock", ctx);
    fn();
    expect(ctx.calls.writes).toHaveLength(1);
    const recovered = JSON.parse(fs.readFileSync(lockFile, "utf8"));
    expect(recovered.pid).toBe(MY_PID);
    expect(recovered.recovered).toBe(true);
  });

  test("[p51] lock DIR vanished with the lock (ENOENT shape) → recovery re-creates dir + lock, no warn-loop", () => {
    // Backlog #51 repro: at heartbeat time the whole {dataDir}/SingletonLock is
    // gone. Pre-fix, the recovery writeFileSync threw ENOENT and the outer catch
    // warn-looped "[InstanceLock] Heartbeat error: ENOENT" every 60s for the
    // whole session (8+ lines in a 262-line log). Discriminator: the write must
    // LAND (pre-fix: writes=0, file absent).
    lockFile = path.join(tmpDir, "SingletonLock", "lock"); // parent dir does NOT exist
    const ctx = mkCtx();
    const fn = runExtracted("_heartbeatInstanceLock", ctx);
    expect(() => fn()).not.toThrow();
    expect(ctx.calls.writes).toHaveLength(1);
    const recovered = JSON.parse(fs.readFileSync(lockFile, "utf8"));
    expect(recovered.pid).toBe(MY_PID);
    expect(recovered.recovered).toBe(true);
  });
});
