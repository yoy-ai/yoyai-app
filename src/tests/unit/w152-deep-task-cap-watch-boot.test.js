import { describe, it, expect, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const { DeepTaskCounter } = require("../../account/deep-task-counter.js");
const { EntitlementGate } = require("../../account/entitlement-gate.js");
const { DeepTaskCapWatch } = require("../../account/deep-task-cap-watch.js");
const {
  startDeepTaskCapWatch,
  resolveGate,
  createLazyGateTarget,
  METER_CHANNEL,
} = require("../../account/deep-task-cap-watch-boot.js");

/**
 * W152 — THE CAP CLOCK ACTUALLY GETS ARMED AT BOOT (Launch Bible §4 + §5).
 *
 * W150 shipped `deep-task-cap-watch.js`: the sweeper that closes an overrunning
 * Deep Task on time. W151's handoff note recorded the remaining gap in plain
 * words — "nothing in this file calls the watcher yet — needs one boot
 * registration to actually start() it". Proven before writing this:
 *
 *     grep -rn 'deep-task-cap-watch' src/ --include=*.js | grep -v src/tests
 *     -> (no results)
 *
 * A module referenced only by its own test is not a feature. The cap had a
 * clock that was never wound.
 *
 * The non-obvious part, and what most of this file pins: the gate does NOT
 * exist at boot. `ToolExecutor._getEntitlementGate()` creates it on first use
 * and caches it. So `new DeepTaskCapWatch({ gate })` at boot gets null, and
 * the watcher's own contract ("inert when nothing is bound") makes `start()`
 * refuse to arm. Naive wiring looks fine, passes review, and does nothing.
 * Hence a lazy proxy, and hence a test that proves the lazy path works where
 * direct binding provably cannot.
 */

const MIN = 60 * 1000;
const BASE = new Date(2026, 9, 21, 12, 0, 0).getTime(); // 21 Oct 2026, 12:00 local

function newCounter(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w152-"));
  return new DeepTaskCounter(
    Object.assign(
      {
        storePath: path.join(dir, "ledger.json"),
        dailyLimit: 5,
        maxTaskDurationMs: 20 * MIN,
        maxActionsPerTask: 150,
      },
      overrides,
    ),
  );
}

/** A gate-shaped object with a real counter, without booting the whole gate. */
function gateWith(counter) {
  const gate = Object.create(EntitlementGate.prototype);
  gate.counter = counter;
  gate.mode = "enforce";
  return gate;
}

/** One genuinely RUNNING task that has blown 20 minutes of continuous work. */
function overrunningTask(counter, key = "conv1:turn1") {
  counter.beginOrContinue(key, { now: BASE });
  for (let m = 4; m <= 16; m += 4) counter.recordAction(key, { now: BASE + m * MIN });
  return key;
}

const OVER = BASE + 20 * MIN + 1000;

describe("W152 / resolveGate — whatever we were handed, we find the gate", () => {
  it("reads the real main-process shape: ToolExecutor._getEntitlementGate()", () => {
    const counter = newCounter();
    const gate = gateWith(counter);
    expect(resolveGate({ _getEntitlementGate: () => gate })).toBe(gate);
  });

  it("accepts a getEntitlementGate() alias", () => {
    const counter = newCounter();
    const gate = gateWith(counter);
    expect(resolveGate({ getEntitlementGate: () => gate })).toBe(gate);
  });

  it("accepts a gate or counter directly", () => {
    const counter = newCounter();
    expect(resolveGate(counter)).toBe(counter);
    expect(resolveGate(gateWith(counter))).not.toBeNull();
  });

  it("returns null for nothing, a primitive, or an empty object", () => {
    expect(resolveGate(null)).toBeNull();
    expect(resolveGate(undefined)).toBeNull();
    expect(resolveGate("gate")).toBeNull();
    expect(resolveGate({})).toBeNull();
  });

  it("survives a getter that throws — fail-open, never propagate", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const target = {
      _getEntitlementGate: () => {
        throw new Error("boom");
      },
    };
    expect(resolveGate(target)).toBeNull();
    warn.mockRestore();
  });

  it("falls through to enforceCaps() when the getter returns null", () => {
    const counter = newCounter();
    const target = Object.assign(counter, { _getEntitlementGate: () => null });
    expect(resolveGate(target)).toBe(target);
  });
});

describe("W152 / lazy binding — the gate does not exist at boot", () => {
  it("PROOF: direct binding to a not-yet-created gate never arms the timer", () => {
    // This is the trap the naive wiring walks into. Pinned so nobody re-tries it.
    const naive = new DeepTaskCapWatch({ gate: null });
    naive.start();
    expect(naive.isRunning()).toBe(false);
    naive.stop();
  });

  it("the lazy proxy resolves a gate that appears AFTER construction", () => {
    const counter = newCounter();
    let gateRef = null; // app has not touched entitlements yet
    const executor = { _getEntitlementGate: () => gateRef };

    const watch = startDeepTaskCapWatch({
      toolExecutor: executor,
      intervalMs: 10 * MIN,
      sweepOnBoot: false,
      notify: () => {},
    });
    expect(watch).not.toBeNull();
    expect(watch.isRunning()).toBe(true);

    // Nothing bound yet -> a sweep is a quiet no-op, not an error.
    const before = watch.sweep(OVER);
    expect(before.count).toBe(0);
    expect(before.error).toBeUndefined();

    // The app finally creates the gate on first use.
    gateRef = gateWith(counter);
    overrunningTask(counter);

    // Same watcher, same timer — now it bites.
    const after = watch.sweep(OVER);
    expect(after.count).toBe(1);
    expect(after.closed[0]).toMatchObject({ endReason: "max_duration", metered: true });

    watch.stop();
  });

  it("createLazyGateTarget reports an empty, well-formed report when unbound", () => {
    const lazy = createLazyGateTarget({ _getEntitlementGate: () => null });
    expect(lazy.enforceCaps(OVER)).toEqual({ closed: [], count: 0, notice: null });
  });
});

describe("W152 / boot — arming, stale-overrun sweep, and the §5 voice", () => {
  it("arms a running watcher and stops cleanly (idempotent)", () => {
    const counter = newCounter();
    const watch = startDeepTaskCapWatch({
      gate: gateWith(counter),
      intervalMs: 10 * MIN,
      sweepOnBoot: false,
      notify: () => {},
    });
    expect(watch.isRunning()).toBe(true);
    watch.start(); // twice is still one timer
    expect(watch.isRunning()).toBe(true);
    watch.stop();
    expect(watch.isRunning()).toBe(false);
    watch.stop(); // never throws
  });

  it("closes a task that overran while the app was CLOSED, at boot", () => {
    const counter = newCounter();
    const key = overrunningTask(counter);

    const notified = [];
    const watch = startDeepTaskCapWatch({
      gate: gateWith(counter),
      intervalMs: 10 * MIN,
      clock: () => OVER,
      notify: (report) => notified.push(report),
    });

    // No waiting a tick: the boot sweep already closed it...
    const last = watch.getLastReport();
    expect(last.count).toBe(1);
    expect(last.closed[0].taskKey).toBe(key);

    // ...and Bible §5: it was SPOKEN about immediately, not on next keystroke.
    expect(notified).toHaveLength(1);
    expect(notified[0].closed[0].endReason).toBe("max_duration");

    watch.stop();
  });

  it("announces each closure exactly once, however often it sweeps", () => {
    const counter = newCounter();
    overrunningTask(counter);
    const notified = [];

    const watch = startDeepTaskCapWatch({
      gate: gateWith(counter),
      intervalMs: 10 * MIN,
      clock: () => OVER,
      notify: (r) => notified.push(r),
    });
    expect(notified).toHaveLength(1);

    watch.sweep(OVER + 1000);
    watch.sweep(OVER + 2000);
    expect(notified).toHaveLength(1); // deduped — no nagging

    watch.stop();
  });

  it("stays silent for a task still inside the cap", () => {
    const counter = newCounter();
    counter.beginOrContinue("conv1:turn1", { now: BASE });
    const notify = vi.fn();

    const watch = startDeepTaskCapWatch({
      gate: gateWith(counter),
      intervalMs: 10 * MIN,
      clock: () => BASE + 19 * MIN,
      notify,
    });

    expect(notify).not.toHaveBeenCalled();
    watch.stop();
  });

  it("never throws and returns null when there is no target at all", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(startDeepTaskCapWatch({})).toBeNull();
    expect(startDeepTaskCapWatch()).toBeNull();
    warn.mockRestore();
  });

  it("keeps the host alive through a notify that throws (fail-open)", () => {
    const counter = newCounter();
    overrunningTask(counter);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const watch = startDeepTaskCapWatch({
      gate: gateWith(counter),
      intervalMs: 10 * MIN,
      clock: () => OVER,
      notify: () => {
        throw new Error("renderer gone");
      },
    });

    expect(watch.getLastReport().count).toBe(1); // the closure still stands
    expect(typeof watch.sweep).toBe("function"); // and the watcher still lives
    watch.stop();
    warn.mockRestore();
  });

  it("voices on the channel the renderer already listens to", () => {
    // No new renderer code: preload's onEntitlementMeter subscribes to this.
    expect(METER_CHANNEL).toBe("entitlement-meter");
  });
});

describe("W152 / structural — the wiring cannot silently disappear again", () => {
  const root = path.resolve(__dirname, "../..");
  const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

  it("init-subsystems.js actually starts the watcher", () => {
    const src = read("init-subsystems.js");
    expect(src).toContain("deep-task-cap-watch-boot");
    expect(src).toContain("startDeepTaskCapWatch(");
    // Armed against the executor, so the lazy getter is the binding path.
    expect(src).toMatch(/startDeepTaskCapWatch\(\{\s*toolExecutor:/);
  });

  it("boot is fail-open and does not sit in main.js's byte ratchet", () => {
    const src = read("init-subsystems.js");
    const at = src.indexOf("startDeepTaskCapWatch(");
    // Span BOTH sides of the call: `try {` sits above it, the catch/`non-fatal`
    // message below it. A one-sided window silently tests only half the guard.
    const guarded = src.slice(Math.max(0, at - 400), at + 500);
    expect(guarded).toContain("try {");
    expect(guarded).toContain("catch");
    expect(guarded).toContain("non-fatal");
  });

  it("exposes the handle for diagnostics", () => {
    expect(read("init-subsystems.js")).toContain("getDeepTaskCapWatch");
  });

  it("the boot module delegates to W150 instead of re-implementing caps", () => {
    const src = read("account/deep-task-cap-watch-boot.js");
    expect(src).toContain("./deep-task-cap-watch");
    expect(src).toContain("new DeepTaskCapWatch(");
    // No threshold may be hardcoded here — 20 min / 150 live in the counter.
    expect(src).not.toMatch(/maxTaskDurationMs\s*[:=]\s*\d/);
    expect(src).not.toMatch(/maxActionsPerTask\s*[:=]\s*\d/);
  });

  it("carries no pricing logic of its own (display/policy lives elsewhere)", () => {
    const src = read("account/deep-task-cap-watch-boot.js");
    expect(src).not.toMatch(/\$\s*(29|290)\b/);
    expect(src).not.toMatch(/dailyLimit\s*[:=]\s*\d/);
  });
});
