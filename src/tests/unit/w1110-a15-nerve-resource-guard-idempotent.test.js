/**
 * W1110-A15 pin — nerve resource guard: REPLACE-NOT-STACK + real teardown.
 *
 * Finding (census-uncatchable, found by the "setInterval with zero clearInterval"
 * heuristic): `wireResourceGuard()` armed its module-level 30 s memory poll by
 * plain assignment and the file contained NO clearInterval anywhere, so the
 * armed handle was module-private and unreleasable. A second wire (fresh relay
 * instance after re-init / heal, or a retry after relay-core-wiring's outer
 * try/catch swallowed a mid-sequence throw) overwrote the handle: the previous
 * poll stayed alive forever, kept pinning the OLD relay closure and kept
 * heartbeating nerveBus every 30 s — with no handle left to clear.
 *
 * FAIL-FIRST: A15-1 (single arm) and A15-2/3 (teardown) are RED without the fix.
 * Harness note: this repo's CJS production files are NOT reachable through
 * `vi.mock` — vitest routes CJS `require` natively, outside the mock graph. So we
 * `createRequire` the same module instance and stub properties in place, and we
 * drive the arming through a stub of global.setInterval/clearInterval.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { createRequire } from "node:module";

const requireCJS = createRequire(import.meta.url);
const MOD = "../../chatroom/nerve-resilience.js";

let arms;
let clears;
let realSetInterval;
let realClearInterval;

function fakeRelay() {
  return { _notifyDesktop: null, healthMonitor: null, smartRouter: null };
}

function freshModule() {
  delete requireCJS.cache[requireCJS.resolve(MOD)];
  return requireCJS(MOD);
}

describe("W1110-A15 nerve resource guard — replace-not-stack + teardown", () => {
  beforeEach(() => {
    arms = [];
    clears = [];
    realSetInterval = global.setInterval;
    realClearInterval = global.clearInterval;
    global.setInterval = (fn, ms) => {
      const handle = {
        ms,
        fn,
        unrefed: false,
        unref() {
          this.unrefed = true;
          return this;
        },
      };
      arms.push(handle);
      return handle;
    };
    global.clearInterval = (h) => {
      clears.push(h);
    };
    // nerve-resilience destructures the nerveBus OBJECT, so stubbing its methods
    // in place keeps the same instance the module under test holds.
    const bus = requireCJS("../../chatroom/nerve-bus.js");
    if (bus && bus.nerveBus) {
      bus.nerveBus.register = () => {};
      bus.nerveBus.heartbeat = () => {};
      bus.nerveBus.error = () => {};
      bus.nerveBus.warn = () => {};
    }
  });

  afterEach(() => {
    global.setInterval = realSetInterval;
    global.clearInterval = realClearInterval;
    delete requireCJS.cache[requireCJS.resolve(MOD)];
  });

  it("A15-1: wiring twice on a fresh relay arms exactly ONE 30s poll (no stacking)", () => {
    const mod = freshModule();
    mod.wireResourceGuard(fakeRelay());
    mod.wireResourceGuard(fakeRelay());
    // Count LIVE polls (armed and never cleared) — a replace-not-stack fix
    // legitimately arms a second handle while clearing the first.
    const polls = arms.filter((a) => a.ms === 30000);
    const live = polls.filter((a) => !clears.includes(a));
    expect(live.length).toBe(1);
    expect(live[0].unrefed).toBe(true);
  });

  it("A15-2: the stacked handle is explicitly cleared before the re-arm (replace, not leak)", () => {
    const mod = freshModule();
    mod.wireResourceGuard(fakeRelay());
    const first = arms.filter((a) => a.ms === 30000)[0];
    mod.wireResourceGuard(fakeRelay());
    expect(clears).toContain(first);
  });

  it("A15-3: disposeResourceGuard() releases the armed poll and is idempotent", () => {
    const mod = freshModule();
    expect(typeof mod.disposeResourceGuard).toBe("function");
    mod.wireResourceGuard(fakeRelay());
    const armed = arms.filter((a) => a.ms === 30000)[0];
    expect(armed).toBeTruthy();

    expect(mod.disposeResourceGuard()).toBe(true);
    expect(clears).toContain(armed);
    expect(mod.disposeResourceGuard()).toBe(false); // second call is a no-op
  });

  it("A15-4: after dispose the guard can be re-armed (dispose is not a one-way kill switch)", () => {
    const mod = freshModule();
    mod.wireResourceGuard(fakeRelay());
    mod.disposeResourceGuard();
    const before = arms.filter((a) => a.ms === 30000).length;
    mod.wireResourceGuard(fakeRelay());
    const after = arms.filter((a) => a.ms === 30000).length;
    expect(after).toBe(before + 1);
  });
});
