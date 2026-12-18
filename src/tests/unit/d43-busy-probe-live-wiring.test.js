"use strict";
/**
 * d43-busy-probe-live-wiring.test.js — D43-F001 fail-first.
 *
 * OBSERVED (pre-fix):
 *   - auto-restart.js `_defaultBusyProbes()` probe #3 does
 *     `require("./scheduler/task-tracker")` but `src/scheduler/` DOES NOT EXIST
 *     anywhere in the repo -> require throws -> caught by the bare `catch` ->
 *     the probe is silently DROPPED. The watchdog has no idea an autonomous
 *     multi-step task is running.
 *   - update-handlers.js `_isTaskBusy()` probe #3 reads
 *     `global.__YOY_TASK_TRACKER`, which is NEVER ASSIGNED anywhere in the repo
 *     (grep of all 1639 js files: only reads + test resets). Probe #2 reads
 *     `global.__YOY_DESKTOP_AGENT` — also never assigned — and calls
 *     `de.isRunning()`, an API DesktopAgent does not expose (it exposes
 *     `getStatus()` / `abort()`).
 *   - Net effect: the R21 "never quit mid-task" guard degrades to a single
 *     30-minute tool-activity window. A long-running task whose last tool call
 *     was >30 min ago is seen as idle -> install-update calls quitAndInstall()
 *     mid-task -> killed session, lost work — the exact harm the guard exists
 *     to prevent.
 *
 * These tests assert BEHAVIOUR against the canonical tracker
 * (src/task-state.js -> tracker.getActive()), not string presence.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { AutoRestart } = require("../../runtime/auto-restart");
const { register } = require("../../ipc/update-handlers");
const { tracker } = require("../../task-state");

const TASK_ID = "d43-live-probe";
const FIXED_NOW = Date.now();

function tmpMarker() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-d43-"));
  return path.join(dir, "auto-restart.json");
}

function makeFakeApp() {
  return {
    relaunchCalls: 0,
    exitCalls: 0,
    relaunch() {
      this.relaunchCalls += 1;
    },
    exit() {
      this.exitCalls += 1;
    },
  };
}

function clearProbeGlobals() {
  delete global.__YOY_NOTE_ACTIVITY_AT;
  delete global.__YOY_DESKTOP_AGENT;
  delete global.__YOY_TASK_TRACKER;
}

/** No stale tool activity, no desktop agent -> ONLY the tracker can make us busy. */
function isolateTrackerProbe() {
  global.__YOY_NOTE_ACTIVITY_AT = 0; // stale (way older than any window)
  global.__YOY_DESKTOP_AGENT = undefined;
}

function startLiveTask() {
  tracker.start(TASK_ID, "drafted"); // real canonical API: sets _active
  return tracker.getActive();
}

function endLiveTask() {
  try {
    tracker.complete(TASK_ID);
  } catch (_e) {
    /* ignore */
  }
  if (tracker.getActive()) tracker._active = null; // defensive
}

function makeFakeIpcMain() {
  const handlers = {};
  return {
    handlers,
    handle(channel, fn) {
      handlers[channel] = fn;
    },
  };
}

function makeUpdater() {
  const state = { quitCalls: 0 };
  return {
    state,
    autoUpdater: {
      quitAndInstall() {
        state.quitCalls += 1;
      },
    },
  };
}

beforeEach(() => {
  clearProbeGlobals();
  isolateTrackerProbe();
});

afterEach(() => {
  endLiveTask();
  clearProbeGlobals();
});

describe("D43-F001 — busy probes must be wired to live sources", () => {
  // ── install-update guard ────────────────────────────────────────────────
  test("install-update REFUSES (busy) while the canonical tracker has an active task", () => {
    startLiveTask();
    const ipc = makeFakeIpcMain();
    const { autoUpdater, state } = makeUpdater();
    register(ipc, { autoUpdater, dualUpdater: {} });

    const res = ipc.handlers["install-update"]();

    expect(res.success).toBe(false);
    expect(res.reason).toBe("busy");
    expect(state.quitCalls).toBe(0); // NEVER quit mid-task
  });

  test("CONTROL: install-update proceeds when nothing is busy", () => {
    const ipc = makeFakeIpcMain();
    const { autoUpdater, state } = makeUpdater();
    register(ipc, { autoUpdater, dualUpdater: {} });

    const res = ipc.handlers["install-update"]();

    expect(res.success).toBe(true);
    expect(state.quitCalls).toBe(1);
  });

  // ── auto-restart watchdog ───────────────────────────────────────────────
  test("watchdog is BUSY while the canonical tracker has an active task", () => {
    startLiveTask();
    const ar = new AutoRestart({
      root: path.dirname(tmpMarker()),
      markerPath: tmpMarker(),
      log: () => {},
      checkIntervalMs: 10,
      idleRequiredMs: 1,
      activityWindowMs: 10,
      git: async () => null,
    });

    expect(ar._isBusyNow()).toBe(true);
  });

  test("watchdog does NOT relaunch while the canonical tracker task is running", async () => {
    startLiveTask();
    const app = makeFakeApp();
    const ar = new AutoRestart({
      root: path.dirname(tmpMarker()),
      markerPath: tmpMarker(),
      log: () => {},
      app,
      checkIntervalMs: 10,
      idleRequiredMs: 1,
      activityWindowMs: 10,
      git: async () => null,
      driftProbe: async () => ({ behind: 2, hash: "aaaa", originHash: "bbbb" }),
    });

    await ar._tick();
    await new Promise((r) => setTimeout(r, 5));
    await ar._tick();
    await new Promise((r) => setTimeout(r, 5));
    await ar._tick();

    expect(app.relaunchCalls).toBe(0); // busy => never interrupt
    ar.stop();
  });

  test("CONTROL: watchdog DOES relaunch when idle + behind (path still works)", async () => {
    const app = makeFakeApp();
    const markerPath = tmpMarker();
    const ar = new AutoRestart({
      root: path.dirname(markerPath),
      markerPath,
      log: () => {},
      app,
      checkIntervalMs: 10,
      idleRequiredMs: 1,
      activityWindowMs: 10,
      git: async () => null,
      driftProbe: async () => ({ behind: 2, hash: "aaaa", originHash: "bbbb" }),
    });

    await ar._tick();
    await new Promise((r) => setTimeout(r, 5));
    await ar._tick();

    expect(app.relaunchCalls).toBe(1);
    ar.stop();
  });

  test("no false-positive: stale activity + no tracker task => not busy", () => {
    const ar = new AutoRestart({
      root: path.dirname(tmpMarker()),
      markerPath: tmpMarker(),
      log: () => {},
      checkIntervalMs: 10,
      idleRequiredMs: 1,
      activityWindowMs: 10,
      git: async () => null,
    });
    expect(ar._isBusyNow()).toBe(false);
  });
});
