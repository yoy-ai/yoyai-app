/**
 * AME W1110-A24 (2026-11-10): auto-update scheduler — settle-once wiring pins.
 *
 * The Class-B census (scripts/audit-listener-lifecycle.cjs) flags
 * src/main/whenready-autoupdate.js at 4 long-lived listeners on `ctx.autoUpdater`
 * with zero removal primitive and no install-once guard.
 *
 * `autoUpdater` is a PROCESS-WIDE Electron singleton, but the orchestrator calls
 * registerAutoUpdate({ get autoUpdater() {...} }) with a FRESH object literal on
 * every invocation — so a ctx-scoped flag could never dedupe. Before this fix a
 * second registration therefore:
 *   • stacked 4 more handler closures → duplicate `update-available` /
 *     `update-progress` / `update-downloaded` IPC emits to the renderer, and
 *   • started a WHOLE second staggered schedule (startup 30–90s + daily +
 *     6h±30m interval), inverting the anti-update-storm design into an
 *     update storm against GitHub,
 *   • and the two recursive chains could never be cancelled (the setTimeout
 *     handles were dropped, so no clearTimeout was possible at all).
 *
 * Fixed with the proven settle-once + clearTimeout + removeListener + unref
 * pattern, module-scoped because the emitter is process-scoped:
 *   _schedule(fn, ms, generation) — tracked handle, unref'd, generation-tagged
 *   _unwire(updater)              — clear every timer, removeListener the exact
 *                                   4 handlers (never removeAllListeners —
 *                                   autoUpdater is shared)
 *   registerAutoUpdate(ctx)       — _unwire() first, then wire generation N+1
 *   detachAutoUpdate()            — shutdown/teardown surface
 *
 * Guards:
 *   G1 source  — teardown happens BEFORE any handler is attached.
 *   G2 source  — every scheduler goes through _schedule(); no bare setTimeout left.
 *   G3 source  — removal is precise (removeListener), removal is not skipped, and
 *                autoUpdater is never removeAllListeners()'d.
 *   G4 runtime — registering twice leaves exactly ONE listener per event.
 *   G5 runtime — every captured timer handle really calls unref().
 *   G6 runtime — re-registration clears the previous generation's handles.
 *   G7 runtime — a superseded chain cannot re-arm (no stacked schedule).
 *   G8 runtime — detachAutoUpdate() leaves 0 listeners and 0 live timers.
 *   G9 runtime — a throwing removeListener() does not abort re-registration.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const FILE = "src/main/whenready-autoupdate.js";
const SRC = fs.readFileSync(path.join(REPO, FILE), "utf8");

const EVENTS = ["update-available", "download-progress", "update-downloaded", "error"];

// ── Fake dual-updater (CJS cache injection) so we can count update checks ──
const DUAL_PATH = path.join(REPO, "src/runtime/dual-updater.js");
const dualCalls = [];
require.cache[DUAL_PATH] = {
  id: DUAL_PATH,
  filename: DUAL_PATH,
  loaded: true,
  exports: {
    checkForUpdates: () => {
      dualCalls.push(Date.now());
      return Promise.resolve({ ok: true });
    },
  },
};

const MOD_PATH = path.join(REPO, FILE);
const mod = require(MOD_PATH);

// ── Fake Electron autoUpdater (singleton emitter) ──
function makeEmitter() {
  const map = new Map();
  return {
    autoDownload: false,
    autoInstallOnAppQuit: false,
    throwOnRemove: false,
    removedCount: 0,
    on(event, fn) {
      if (!map.has(event)) map.set(event, []);
      map.get(event).push(fn);
      return this;
    },
    removeListener(event, fn) {
      if (this.throwOnRemove) throw new Error("removeListener exploded");
      const arr = map.get(event) || [];
      const i = arr.indexOf(fn);
      if (i >= 0) {
        arr.splice(i, 1);
        this.removedCount++;
      }
      return this;
    },
    listenerCount(event) {
      return (map.get(event) || []).length;
    },
    total() {
      let n = 0;
      for (const arr of map.values()) n += arr.length;
      return n;
    },
    map,
  };
}

// ── Fake timer surface: capture handles so we can assert unref/clear ──
function captureTimers() {
  const handles = [];
  const origSet = global.setTimeout;
  const origClear = global.clearTimeout;
  global.setTimeout = (fn, ms) => {
    const h = {
      fn,
      ms,
      unrefCalls: 0,
      cleared: false,
      unref() {
        this.unrefCalls++;
        return this;
      },
    };
    handles.push(h);
    return h;
  };
  global.clearTimeout = (h) => {
    if (h && typeof h === "object") h.cleared = true;
  };
  return {
    handles,
    restore() {
      global.setTimeout = origSet;
      global.clearTimeout = origClear;
    },
  };
}

let timers;
beforeEach(() => {
  mod.detachAutoUpdate();
  dualCalls.length = 0;
  timers = captureTimers();
});
afterEach(() => {
  mod.detachAutoUpdate();
  timers.restore();
});

describe("W1110-A24 auto-update settle-once wiring", () => {
  it("G1 source: teardown runs BEFORE any handler is attached", () => {
    const unwireIdx = SRC.indexOf("_unwire(updater);");
    const firstOnIdx = SRC.indexOf('on("update-available"');
    expect(unwireIdx).toBeGreaterThan(-1);
    expect(firstOnIdx).toBeGreaterThan(-1);
    expect(unwireIdx).toBeLessThan(firstOnIdx);
    // the guard + generation bump must also precede the first handler
    expect(SRC.indexOf("const generation = ++_wiring.generation;")).toBeLessThan(firstOnIdx);
    // and no handler may be attached through ctx.autoUpdater directly any more
    expect(SRC.includes("ctx.autoUpdater.on(")).toBe(false);
  });

  it("G2 source: every scheduler routes through _schedule(), no bare setTimeout remains", () => {
    expect(SRC).toContain("function _schedule(fn, ms, generation)");
    // startup + daily + interval self-rearm + initial interval arm = 4 call sites
    const calls = SRC.match(/_schedule\(/g) || [];
    expect(calls.length).toBe(5); // 1 definition + 4 call sites
    // the ONLY raw setTimeout left is the one inside _schedule itself
    const raw = SRC.match(/[^_]setTimeout\(/g) || [];
    expect(raw.length).toBe(1);
    // every call site (all but the definition) carries the generation token
    const callSites = SRC.split("_schedule(")
      .slice(1)
      .filter((s) => !s.startsWith("fn, ms, generation)"));
    expect(callSites.length).toBe(4);
    // the generation token may sit after the (multi-line) callback body
    for (const site of callSites) expect(site.slice(0, 500)).toContain("generation");
  });

  it("G3 source: precise removeListener teardown, never removeAllListeners on the shared singleton", () => {
    expect(SRC).toContain("target.removeListener(event, handler)");
    expect(SRC).toContain("const target = owner || fallback;");
    expect(SRC).toContain("function _unwire(fallback)");
    expect(SRC.includes("removeAllListeners(")).toBe(false);
    // handlers are attached through the tracking helper, never directly
    expect(SRC).toContain('on("update-available", ');
    expect(SRC).toContain('on("download-progress", ');
    expect(SRC).toContain('on("update-downloaded", ');
    expect(SRC).toContain('on("error", ');
  });

  it("G4 runtime: registering twice leaves exactly ONE listener per event", () => {
    const a = makeEmitter();
    mod.registerAutoUpdate({ autoUpdater: a });
    expect(a.total()).toBe(4);
    for (const ev of EVENTS) expect(a.listenerCount(ev)).toBe(1);

    const b = makeEmitter();
    mod.registerAutoUpdate({ autoUpdater: b });
    expect(b.total()).toBe(4);
    for (const ev of EVENTS) expect(b.listenerCount(ev)).toBe(1);
    // the 4 first-generation handlers were detached, not orphaned
    expect(a.total()).toBe(0);
    expect(a.removedCount).toBe(4);

    // silent-background config still applied
    expect(b.autoDownload).toBe(true);
    expect(b.autoInstallOnAppQuit).toBe(true);
  });

  it("G5 runtime: every scheduler handle really calls unref()", () => {
    const a = makeEmitter();
    mod.registerAutoUpdate({ autoUpdater: a });
    expect(timers.handles.length).toBe(3); // startup + daily + interval
    for (const h of timers.handles) {
      expect(h.unrefCalls).toBeGreaterThan(0);
    }
  });

  it("G6 runtime: re-registration clears the previous generation's handles", () => {
    const a = makeEmitter();
    mod.registerAutoUpdate({ autoUpdater: a });
    const gen1 = [...timers.handles];
    expect(gen1.length).toBe(3);

    const b = makeEmitter();
    mod.registerAutoUpdate({ autoUpdater: b });
    for (const h of gen1) expect(h.cleared).toBe(true);
    expect(timers.handles.length).toBe(6); // 3 new handles, none stacked repeatedly
  });

  it("G7 runtime: a superseded chain cannot re-arm (no doubled schedule)", () => {
    const a = makeEmitter();
    mod.registerAutoUpdate({ autoUpdater: a });
    const oldChain = timers.handles[2]; // interval chain

    const b = makeEmitter();
    mod.registerAutoUpdate({ autoUpdater: b });
    const afterSecond = timers.handles.length;
    expect(afterSecond).toBe(6);

    dualCalls.length = 0;
    oldChain.fn(); // stale tick from generation 1 must be inert
    expect(timers.handles.length).toBe(afterSecond);
    expect(dualCalls.length).toBe(0);

    // ...while the CURRENT chain still works and re-arms exactly once
    const liveChain = timers.handles[timers.handles.length - 1];
    liveChain.fn();
    expect(dualCalls.length).toBe(1);
    expect(timers.handles.length).toBe(afterSecond + 1);
  });

  it("G8 runtime: detachAutoUpdate() leaves 0 listeners and 0 live timers", () => {
    const a = makeEmitter();
    mod.registerAutoUpdate({ autoUpdater: a });
    const gen = [...timers.handles];
    mod.detachAutoUpdate();
    expect(a.total()).toBe(0);
    for (const h of gen) expect(h.cleared).toBe(true);
    // a stale tick after detach must not resurrect the schedule
    const before = timers.handles.length;
    gen[2].fn();
    expect(timers.handles.length).toBe(before);
  });

  it("G9 runtime: a throwing removeListener() does not abort re-registration", () => {
    const a = makeEmitter();
    mod.registerAutoUpdate({ autoUpdater: a });
    a.throwOnRemove = true;
    const b = makeEmitter();
    expect(() => mod.registerAutoUpdate({ autoUpdater: b })).not.toThrow();
    expect(b.total()).toBe(4);
    for (const ev of EVENTS) expect(b.listenerCount(ev)).toBe(1);
  });
});
