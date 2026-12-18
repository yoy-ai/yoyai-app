/**
 * W1110-A20 — TaskScheduler health-check interval + powerMonitor listener lifecycle.
 *
 * WHY THIS PIN EXISTS (real defect found on main ec5de5b92):
 *
 *   `src/runtime/scheduler/health-family.js` `_startHealthCheck()` arms a 5-minute
 *   interval into `this._healthInterval` with NO replace-not-stack guard. The very
 *   same file already got that guard applied to `_storeWatchTimer` in
 *   [AME v3 2026-10-28] ("store-watch was never cleared: it kept stat-ing the store
 *   and re-arming tasks after stop(), and a second start() leaked a duplicate
 *   timer") — but `_healthInterval` was left out of that fix. `lifecycle-family.js`
 *   stop() clears it and never nulls it, so the handle domain stays stale and a
 *   second arm path overwrites the only reference to the live interval.
 *
 *   Consequence: the first 5-min health interval becomes PERMANENTLY UNREACHABLE —
 *   `stop()` can only ever clear the newest handle. It keeps calling
 *   `_runHealthCheck()`, which re-arms recurring tasks (`_armRecurring`) against a
 *   scheduler the process believes is stopped. Same failure shape as the P0
 *   2026-10-29 fleet incident (cancelled 10-min heartbeat fired 167 silent beats).
 *
 *   `_registerPowerMonitor()` has the identical defect on the EventEmitter side: a
 *   second registration overwrites `this._powerResumeFn`, so the previously
 *   attached "resume" listener is unreachable and `removeListener` can never take
 *   it off. Every extra listener re-arms the whole store on OS wake.
 *
 * Why both existing censuses are blind here: the handle IS bound and IS unref'd,
 * so `audit-interval-leaks.js` (discarded-handle only) and
 * `audit-timer-async-callback.cjs` (async-callback try/catch only) structurally
 * cannot see it. Same blind spot class as W1110-A18/A19.
 *
 * Fail-first: A20-2 / A20-3 / A20-4 / A20-5 / A20-6 are RED on pre-fix main.
 * A20-1 is intentionally GREEN pre-fix (behaviour-preservation anchor) — proof
 * the pin is surgical, not a blanket rewrite.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import Module from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(__dirname, "..", "..", "..");

async function loadScheduler() {
  const mod = await import("../../runtime/scheduler/index.js");
  return mod.TaskScheduler || mod.default?.TaskScheduler || mod.default;
}

/** Patch global setInterval/clearInterval so we can count LIVE handles exactly. */
function installTimerSpy() {
  const live = new Set();
  const origSet = global.setInterval;
  const origClear = global.clearInterval;
  global.setInterval = function (fn, ms) {
    const h = origSet(fn, ms);
    live.add(h);
    if (h && typeof h.unref === "function") {
      h.unref(); // keep the test runner free; we only care about liveness
      h.__wasUnrefed = true;
    }
    return h;
  };
  global.clearInterval = function (h) {
    live.delete(h);
    return origClear(h);
  };
  return {
    live,
    restore() {
      global.setInterval = origSet;
      global.clearInterval = origClear;
    },
  };
}

/** Fake electron.powerMonitor injected via Module._load (electron is not installed here). */
function installElectronStub() {
  const listeners = [];
  const fakePowerMonitor = {
    on(evt, fn) {
      if (evt === "resume") listeners.push(fn);
    },
    removeListener(evt, fn) {
      if (evt !== "resume") return;
      const i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    },
  };
  const origLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === "electron") return { powerMonitor: fakePowerMonitor };
    return origLoad.call(this, request, parent, isMain);
  };
  return {
    listeners,
    restore() {
      Module._load = origLoad;
    },
  };
}

function makeInstance(Scheduler) {
  const s = Object.create(Scheduler.prototype);
  s._timers = new Map();
  s._running = false;
  s._healthInterval = null;
  s._storeWatchTimer = null;
  s._powerResumeFn = null;
  s.monitor = { stop() {} };
  s.store = { getTasks: () => [], cleanupStale() {}, updateTask() {} };
  s.emit = () => {};
  return s;
}

describe("W1110-A20 scheduler health-check timer + powerMonitor lifecycle", () => {
  it("A20-1 baseline preserved: one arm binds a live, unref'd handle", async () => {
    const Scheduler = await loadScheduler();
    const spy = installTimerSpy();
    try {
      const s = makeInstance(Scheduler);
      s._startHealthCheck();
      expect(spy.live.size).toBe(1);
      expect(spy.live.has(s._healthInterval)).toBe(true);
      expect(s._healthInterval.__wasUnrefed).toBe(true);
    } finally {
      spy.restore();
    }
  });

  it("A20-2 replace-not-stack: a second _startHealthCheck() leaves exactly ONE live interval", async () => {
    const Scheduler = await loadScheduler();
    const spy = installTimerSpy();
    try {
      const s = makeInstance(Scheduler);
      s._startHealthCheck();
      const first = s._healthInterval;
      s._startHealthCheck();
      expect(spy.live.size).toBe(1); // pre-fix: 2 (first handle orphaned forever)
      expect(spy.live.has(first)).toBe(false); // the old handle must be released
      expect(spy.live.has(s._healthInterval)).toBe(true);
    } finally {
      spy.restore();
    }
  });

  it("A20-3 settle-once: stop() releases the interval AND nulls the handle", async () => {
    const Scheduler = await loadScheduler();
    const spy = installTimerSpy();
    try {
      const s = makeInstance(Scheduler);
      s._startHealthCheck();
      s.stop();
      expect(spy.live.size).toBe(0);
      expect(s._healthInterval).toBe(null); // pre-fix: stale handle kept forever
    } finally {
      spy.restore();
    }
  });

  it("A20-4 settle-once: re-registering the power monitor does not stack resume listeners", async () => {
    const Scheduler = await loadScheduler();
    const electron = installElectronStub();
    try {
      const s = makeInstance(Scheduler);
      s._registerPowerMonitor();
      const firstFn = s._powerResumeFn;
      expect(electron.listeners.length).toBe(1);
      s._registerPowerMonitor();
      expect(electron.listeners.length).toBe(1); // pre-fix: 2 (first fn unreachable)
      expect(electron.listeners[0]).toBe(s._powerResumeFn);
      expect(electron.listeners.includes(firstFn)).toBe(false);
    } finally {
      electron.restore();
    }
  });

  it("A20-5 full stop→start round-trip leaves exactly one live interval", async () => {
    const Scheduler = await loadScheduler();
    const spy = installTimerSpy();
    try {
      const s = makeInstance(Scheduler);
      s._startHealthCheck();
      s.stop();
      s._startHealthCheck();
      expect(spy.live.size).toBe(1);
    } finally {
      spy.restore();
    }
  });

  it("A20-6 anti-regression: source contracts are present (guard + null-out)", async () => {
    // RE-ANCHOR [A6 clock-change-schedules 2026-12-12]: health-family.js and
    // lifecycle-family.js were touched by the wall-clock re-arm fix
    // (noteArmWallDue bookkeeping + the _recheckArmedWallClock call). Neither
    // change alters the contracts pinned below: _startHealthCheck still clears
    // _healthInterval before re-arming, the power-monitor handler is still
    // detached before re-adding, and stop() still nulls the health handle. All
    // three regexes and every assertion are byte-identical - only this note is
    // new, so the lineage pin is explicitly re-affirmed, not silently drifted.
    const health = fs.readFileSync(path.join(REPO, "src/runtime/scheduler/health-family.js"), "utf8");
    const lifecycle = fs.readFileSync(path.join(REPO, "src/runtime/scheduler/lifecycle-family.js"), "utf8");

    // replace-not-stack guard in _startHealthCheck, before the setInterval arm
    expect(health).toMatch(/if \(this\._healthInterval\) \{\s*\n\s*clearInterval\(this\._healthInterval\)/);
    // power-monitor settle-once: detach the previous handler before re-adding
    expect(health).toMatch(/removeListener\("resume", this\._powerResumeFn\)/);
    // stop() must null the health handle (stale-handle leak)
    expect(lifecycle).toMatch(/this\._healthInterval = null/);
  });
});
