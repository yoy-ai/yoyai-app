/**
 * AME W1110-A24 (2026-11-10): desktop-sense helper-process settle-once pins.
 *
 * The Class-B census (scripts/audit-listener-lifecycle.cjs) flags
 * src/tools/desktop-sense.js: 3 long-lived listeners on the spawned a11y-watch
 * helper (`this._proc`), zero removal primitives, no install-once guard.
 *
 * Real defect (not theoretical): start() attached `error`/`exit` handlers that
 * did a blind `this._proc = null`. stop() killed the proc and nulled the slot,
 * but the OLD proc's handlers could still fire afterwards (a crash already in
 * flight, or a restart in the same tick). When they did, they clobbered the
 * handle of the NEW proc — so isRunning() reported false while the helper was
 * alive, and stop() could no longer reach it (orphan daemon). stop() also left
 * the `stdout` 'data' closure attached, so a late chunk from a dead helper kept
 * ingesting events into the live ring buffer.
 *
 * Fixed with the settle-once pattern:
 *   _settleProc(proc): detach data/exit/error listeners unconditionally, then
 *                      reset the slot ONLY when `this._proc === proc`.
 *   start():           settle any dead/stale handle before spawning; handlers
 *                      route through _settleProc(proc) (identity-bound).
 *   stop():            settle first (detach), then SIGTERM — stateless after.
 *
 * Guards:
 *   G1 source  — `_settleProc` exists, owns removeAllListeners, identity-bound.
 *   G2 source  — start()'s error/exit handlers route through _settleProc.
 *   G3 runtime — normal `exit`: slot cleared, all listeners detached.
 *   G4 runtime — STALE settle: an old proc must not clear the current handle.
 *   G5 runtime — stop(): listener-detach before kill + idempotent (1 kill).
 *   G6 runtime — late 'data' after stop() does not reach the event ring.
 *   G7 runtime — start() over a dead stale handle detaches it, then swaps.
 *   G8 runtime — spawn 'error' path stays fail-safe and a restart still works.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const FILE = "src/tools/desktop-sense.js";
const SRC = fs.readFileSync(path.join(REPO, FILE), "utf8");

// ── minimal EventEmitter (hand-rolled so listener counts are inspectable) ──
class FakeEmitter {
  constructor() {
    this._l = new Map();
  }
  on(ev, fn) {
    const a = this._l.get(ev) || [];
    a.push(fn);
    this._l.set(ev, a);
    return this;
  }
  once(ev, fn) {
    const w = (...args) => {
      this.removeListener(ev, w);
      fn(...args);
    };
    return this.on(ev, w);
  }
  removeListener(ev, fn) {
    const a = this._l.get(ev) || [];
    this._l.set(
      ev,
      a.filter((f) => f !== fn),
    );
    return this;
  }
  removeAllListeners(ev) {
    if (ev === undefined) this._l.clear();
    else this._l.set(ev, []);
    return this;
  }
  listenerCount(ev) {
    return (this._l.get(ev) || []).length;
  }
  totalListeners() {
    let n = 0;
    for (const a of this._l.values()) n += a.length;
    return n;
  }
  emit(ev, ...args) {
    for (const fn of [...(this._l.get(ev) || [])]) fn(...args);
    return true;
  }
}

class FakeProc extends FakeEmitter {
  constructor(cmd, args, opts) {
    super();
    this.cmd = cmd;
    this.args = args;
    this.opts = opts;
    this.stdout = new FakeEmitter();
    this.stderr = new FakeEmitter();
    this.pid = 4200 + FakeProc.spawned;
    this.killCalls = 0;
    this.killed = false;
    this.exitCode = null;
    FakeProc.spawned++;
    FakeProc.instances.push(this);
  }
  kill() {
    this.killCalls++;
    this.killed = true;
    return true;
  }
}
FakeProc.spawned = 0;
FakeProc.instances = [];

function loadSense(fakeSpawn) {
  const mod = { exports: {} };
  const abs = path.join(REPO, FILE);
  // Relative ids resolve from the SOURCE dir (Node semantics), not this test's dir.
  const fakeRequire = (id) =>
    id === "child_process"
      ? { spawn: fakeSpawn }
      : id.startsWith(".")
        ? require(path.resolve(path.dirname(abs), id))
        : require(id);
  // eslint-disable-next-line no-new-func
  const fn = new Function("exports", "require", "module", "__filename", "__dirname", SRC);
  fn(mod.exports, fakeRequire, mod, abs, path.dirname(abs));
  return mod.exports;
}

function freshSense() {
  FakeProc.instances = [];
  FakeProc.spawned = 0;
  const spawn = (...a) => new FakeProc(...a);
  const { DesktopSense } = loadSense(spawn);
  return new DesktopSense();
}

describe("W1110-A24 desktop-sense helper proc — settle-once", () => {
  it("G1 source: _settleProc owns removeAllListeners + identity-bound slot reset", () => {
    expect(SRC).toMatch(/_settleProc\(proc\)\s*\{/);
    const body = SRC.slice(SRC.indexOf("_settleProc(proc)"), SRC.indexOf("start() {"));
    expect(body).toMatch(/removeAllListeners\('data'\)/);
    expect(body).toMatch(/removeAllListeners\('exit'\)/);
    expect(body).toMatch(/removeAllListeners\('error'\)/);
    // slot reset must be conditional on proc identity
    expect(body).toMatch(/if \(this\._proc === proc\) this\._proc = null;/);
  });

  it("G2 source: start() handlers route through _settleProc, no blind null", () => {
    const startBody = SRC.slice(SRC.indexOf("start() {"), SRC.indexOf("stop() {"));
    expect(startBody).toMatch(/on\('error'[\s\S]*?_settleProc\(proc\)/);
    expect(startBody).toMatch(/on\('exit'[\s\S]*?_settleProc\(proc\)/);
    expect(startBody).not.toMatch(/this\._proc = null/);
    // stale handle settled BEFORE the new spawn
    expect(startBody.indexOf("_settleProc(this._proc)")).toBeLessThan(startBody.indexOf("spawn(HELPER"));
  });

  it("G3 runtime: normal exit clears the slot and detaches every listener", () => {
    const s = freshSense();
    const r = s.start();
    const p = FakeProc.instances[0];
    expect(r.ok).toBe(true);
    expect(s.isRunning()).toBe(true);
    const before = p.listenerCount("exit") + p.listenerCount("error") + p.stdout.listenerCount("data");
    expect(before).toBe(3);

    p.exitCode = 0;
    p.emit("exit", 0);

    expect(s._proc).toBe(null);
    expect(p.listenerCount("exit")).toBe(0);
    expect(p.listenerCount("error")).toBe(0);
    expect(p.stdout.listenerCount("data")).toBe(0);
    expect(s.isRunning()).toBe(false);
  });

  it("G4 runtime: a STALE settle must not clear the current handle", () => {
    const s = freshSense();
    s.start(); // proc A
    const a = FakeProc.instances[0];
    s.start(); // still running → no new spawn
    expect(FakeProc.instances.length).toBe(1);

    s.stop(); // detach A, kill A
    s.start(); // proc B
    const b = FakeProc.instances[1];
    expect(s._proc).toBe(b);

    // A's handlers were detached, but simulate a late in-flight settle of A:
    s._settleProc(a);

    expect(s._proc).toBe(b); // ← the whole point: no stale clobber
    expect(s.isRunning()).toBe(true);
    expect(b.listenerCount("exit")).toBe(1);
    expect(b.stdout.listenerCount("data")).toBe(1);
  });

  it("G5 runtime: stop() detaches before kill and is idempotent", () => {
    const s = freshSense();
    s.start();
    const p = FakeProc.instances[0];
    // detach must happen BEFORE kill (order pinned via spy on kill)
    let listenersAtKill = -1;
    const realKill = p.kill.bind(p);
    p.kill = () => {
      listenersAtKill = p.listenerCount("exit") + p.listenerCount("error") + p.stdout.listenerCount("data");
      return realKill();
    };

    s.stop();
    expect(listenersAtKill).toBe(0);
    expect(p.killCalls).toBe(1);
    expect(s._proc).toBe(null);

    s.stop(); // twice
    expect(p.killCalls).toBe(1);
  });

  it("G6 runtime: late stdout chunk after stop() never reaches the ring", () => {
    const s = freshSense();
    s.start();
    const p = FakeProc.instances[0];
    const before = s._events.length;

    s.stop();
    p.stdout.emit("data", Buffer.from('{"type":"app_focus","name":"Ghost","title":"late"}\n'));

    expect(s._events.length).toBe(before);
    expect(s._state.focusApp || null).toBe(null);
  });

  it("G7 runtime: start() detaches a dead stale handle before swapping", () => {
    const s = freshSense();
    s.start();
    const a = FakeProc.instances[0];
    a.exitCode = 1; // died without our handler running (simulated crash window)
    expect(s.isRunning()).toBe(false);

    s.start();
    const b = FakeProc.instances[1];
    expect(FakeProc.instances.length).toBe(2);
    expect(s._proc).toBe(b);
    expect(a.listenerCount("exit")).toBe(0);
    expect(a.stdout.listenerCount("data")).toBe(0);
    expect(s.isRunning()).toBe(true);
  });

  it("G8 runtime: spawn 'error' stays fail-safe and restart still works", () => {
    const s = freshSense();
    s.start();
    const p = FakeProc.instances[0];
    p.emit("error", new Error("ENOENT"));
    expect(s._proc).toBe(null);
    expect(p.listenerCount("error")).toBe(0);

    s.start();
    expect(FakeProc.instances.length).toBe(2);
    expect(s.isRunning()).toBe(true);
  });
});
