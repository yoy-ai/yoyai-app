// P3-148 regression pins — [2026-11-01] mini1/GraceRoy ran CDP-blind after a
// duplicate-generation boot.
//
// Live log (mini1, 2026-10-31T20:07:49Z), in order:
//   [InstanceLock] PID 68423 alive but not YOY — recycled PID, removing stale lock
//   [DupMainGuard] port 9242 held by stale generation pids=[68423] — killing
//   [DupMainGuard] SIGKILL escalation done for pids=[68423]   (20:08:00.9)
// The guard worked — but Chromium had already tried to bind 9242 while the stale
// generation still owned it, and it never retries (`bind() failed: Address
// already in use (48)`). The new generation then ran LIVE but BLIND: webhook, TTS
// and turns fine, `curl 127.0.0.1:9242/json/version` → 000 until a human
// kickstart. Every CDP-based health check is worthless in that state, which is
// exactly why it went unnoticed.
//
// Fix pinned here: src/main/cdp-bind-recovery.js — after DupMainGuard settles, if
// it retired a stale generation AND our debug port never comes up, relaunch ONCE
// with a marker argv. Never relaunches when nothing was retired, never loops.

const fs = require("fs");
const path = require("path");
const net = require("net");

const REPO = path.resolve(__dirname, "..", "..", "..");
const MOD = path.join(REPO, "src", "main", "cdp-bind-recovery.js");
const MAIN = path.join(REPO, "src", "main.js");
const ORCH = path.join(REPO, "src", "main", "whenready-orchestrator.js");

const ARGV = ["/electron", ".", "--remote-debugging-port=9242"];

/** Minimal call recorder (this suite is CommonJS — no vitest import possible). */
function spy() {
  const calls = [];
  const fn = (...args) => {
    calls.push(args);
  };
  fn.calls = calls;
  fn.count = () => calls.length;
  fn.calledWith = (...expected) => calls.some((c) => expected.every((v, i) => c[i] === v));
  return fn;
}

/** Probe stub driven by a scripted answer queue (default: false = nothing listening). */
function scriptedProbe(answers) {
  const queue = answers.slice();
  const probe = async () => (queue.length ? queue.shift() : false);
  probe.remaining = () => queue.length;
  return probe;
}

describe("P3-148: CDP bind recovery after a stale generation is retired", () => {
  const m = require(MOD);

  test("no --remote-debugging-port ⇒ never acts", async () => {
    const relaunch = spy();
    const exit = spy();
    const r = await m.recoverDevtoolsPort({
      argv: ["/electron", "."],
      guardResult: { guarded: true, killed: [68423] },
      probe: scriptedProbe([false]),
      relaunch,
      exit,
    });
    expect(r.action).toBe("skipped");
    expect(r.reason).toBe("no-debug-port");
    expect(relaunch.count()).toBe(0);
    expect(exit.count()).toBe(0);
  });

  test("no stale generation retired ⇒ healthy boot is never disturbed", async () => {
    const relaunch = spy();
    const exit = spy();
    for (const guardResult of [null, { guarded: false, killed: [] }, { guarded: true, killed: [] }]) {
      const r = await m.recoverDevtoolsPort({
        argv: ARGV,
        guardResult,
        probe: scriptedProbe([false, false, false, false, false, false]),
        relaunch,
        exit,
      });
      expect(r.action).toBe("skipped");
      expect(r.reason).toBe("no-stale-generation");
    }
    expect(relaunch.count()).toBe(0);
    expect(exit.count()).toBe(0);
  });

  test("marker argv (already the relaunch attempt) ⇒ no second relaunch (no loop)", async () => {
    const relaunch = spy();
    const exit = spy();
    const r = await m.recoverDevtoolsPort({
      argv: ARGV.concat(m.MARKER),
      guardResult: { guarded: true, killed: [68423] },
      probe: scriptedProbe([false, false, false, false, false]),
      relaunch,
      exit,
    });
    expect(r.reason).toBe("already-attempted");
    expect(relaunch.count()).toBe(0);
  });

  test("BEHAVIORAL: stale pid killed + port never comes up ⇒ relaunch ONCE, then exit(0)", async () => {
    const relaunch = spy();
    const exit = spy();
    // [held, cleared, then never listens again] — the real incident shape
    const probe = scriptedProbe([true, false, false, false, false, false]);
    const r = await m.recoverDevtoolsPort({
      argv: ARGV,
      guardResult: { guarded: true, killed: [68423] },
      probe,
      relaunch,
      exit,
      intervalMs: 0,
      log: () => {},
    });
    expect(r.action).toBe("relaunched");
    expect(r.port).toBe(9242);
    expect(relaunch.count()).toBe(1);
    expect(relaunch.calledWith(m.MARKER)).toBe(true);
    expect(exit.count()).toBe(1);
    expect(exit.calledWith(0)).toBe(true);
  });

  test("port still held after SIGKILL escalation ⇒ ambiguous, do NOT relaunch", async () => {
    const relaunch = spy();
    const exit = spy();
    const r = await m.recoverDevtoolsPort({
      argv: ARGV,
      guardResult: { guarded: true, killed: [68423] },
      probe: scriptedProbe([true, true, true, true]),
      relaunch,
      exit,
      attempts: 3,
      intervalMs: 0,
      log: () => {},
    });
    expect(r.action).toBe("skipped");
    expect(r.reason).toBe("port-still-held");
    expect(relaunch.count()).toBe(0);
  });

  test("our own debug server wins the race ⇒ healthy, never relaunch a working app", async () => {
    const relaunch = spy();
    const exit = spy();
    const r = await m.recoverDevtoolsPort({
      argv: ARGV,
      guardResult: { guarded: true, killed: [68423] },
      probe: scriptedProbe([true, false, true]), // held → cleared → listening (ours)
      relaunch,
      exit,
      intervalMs: 0,
    });
    expect(r.action).toBe("healthy");
    expect(relaunch.count()).toBe(0);
    expect(exit.count()).toBe(0);
  });

  test("relaunch throwing stays fail-open (no exit, boot continues)", async () => {
    const exit = spy();
    const r = await m.recoverDevtoolsPort({
      argv: ARGV,
      guardResult: { guarded: true, killed: [68423] },
      probe: scriptedProbe([true, false, false, false, false, false]),
      relaunch: () => {
        throw new Error("relaunch exploded");
      },
      exit,
      intervalMs: 0,
      log: () => {},
    });
    expect(r.action).toBe("skipped");
    expect(r.reason).toBe("relaunch-failed");
    expect(exit.count()).toBe(0);
  });

  test("killedCount ignores junk pids (never counts our own / NaN)", () => {
    expect(m.killedCount({ killed: [1, 2] })).toBe(2);
    expect(m.killedCount({ killed: [Number.NaN, "x", null, 0, -5] })).toBe(0);
    expect(m.killedCount(null)).toBe(0);
    expect(m.killedCount({})).toBe(0);
  });

  test("probePort is real: true against a live listener, false once it closes", async () => {
    const srv = net.createServer(() => {});
    const port = await new Promise((res) => srv.listen(0, "127.0.0.1", () => res(srv.address().port)));
    expect(await m.probePort(port, 600)).toBe(true);
    await new Promise((res) => srv.close(res));
    expect(await m.probePort(port, 300)).toBe(false);
  });

  test("settleGuard never throws and yields null on rejection/hang", async () => {
    await expect(m.settleGuard(Promise.reject(new Error("boom")))).resolves.toBeNull();
    await expect(m.settleGuard(new Promise(() => {}), 10)).resolves.toBeNull();
    await expect(m.settleGuard(Promise.resolve({ guarded: false, killed: [] }))).resolves.toEqual({
      guarded: false,
      killed: [],
    });
  });
});

describe("P3-148 wiring pins (boot path actually calls it)", () => {
  test("main.js keeps the guard verdict reachable via ctx.dupGuardPromise", () => {
    const src = fs.readFileSync(MAIN, "utf8");
    expect(src).toMatch(/_dupGuardPromise\s*=\s*require\("\.\/main\/duplicate-main-guard"\)/);
    expect(src).toMatch(/get dupGuardPromise\(\)\s*\{\s*return _dupGuardPromise;\s*\}/);
    // the guard must still be fail-open and never awaited at module load
    expect(src).toMatch(/guard failed \(fail-open\)/);
  });

  test("whenready orchestrator runs recovery BEFORE packint/prewarm and aborts the boot", () => {
    const src = fs.readFileSync(ORCH, "utf8");
    const rec = src.indexOf("createWhenreadyCdpRecovery");
    const pack = src.indexOf('require("./whenready-packint")');
    const prewarm = src.indexOf('require("./whenready-prewarm")');
    expect(rec).toBeGreaterThan(-1);
    expect(rec).toBeLessThan(pack);
    expect(rec).toBeLessThan(prewarm);
    // must abandon the boot when the replacement process is starting
    expect(src.slice(rec, pack)).toMatch(/if \(await recoverCdp\(\)\) return;/);
    expect(src.slice(rec, pack)).toMatch(/fail-open/);
  });
});
