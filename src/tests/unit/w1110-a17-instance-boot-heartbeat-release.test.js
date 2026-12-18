/**
 * W1110-A17 — instance-boot lock heartbeat lifecycle pins (vitest)
 *
 * Finding (AME census `setInterval without clearInterval`, src/main/instance-boot.js L43):
 *   setInterval(_heartbeatInstanceLock, 60 * 1000).unref();
 *
 * The handle was dropped on the floor:
 *   - nothing in the file ever called clearInterval → the 60s lock heartbeat was
 *     un-clearable and unreachable for the whole process lifetime;
 *   - createInstanceBoot() returned only { gotTheLock, releaseInstanceLock }, so a
 *     caller had no teardown API at all;
 *   - worse, `_heartbeatInstanceLock` re-creates the lock file whenever it finds it
 *     gone ("recovered"), and releaseInstanceLock() does not reset the acquired flag —
 *     so a release followed by a still-armed heartbeat RESURRECTS the lock file with a
 *     dying PID, making the next launch of the same userDataDir stand down / see EEXIST.
 *
 * These pins fail on the pre-fix file (A17-1 has no teardown export; A17-3 resurrects).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const bootPath = path.resolve(__dirname, "../../main/instance-boot.js");

function makeApp(userDataDir) {
  return {
    getPath: () => userDataDir,
    on: () => {},
    quit: () => {},
    requestSingleInstanceLock: () => true,
  };
}

let tmpRoot;
let lockFile;

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "w1110-a17-"));
  lockFile = path.join(tmpRoot, "locks", "instance.lock"); // [p50] relocated off Chromium's SingletonLock path
  vi.useFakeTimers();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch (_) {
    /* best-effort tmp cleanup */
  }
});

describe("W1110-A17 instance-boot lock heartbeat lifecycle", () => {
  it("A17-1: returns a stopInstanceLockHeartbeat teardown API (no teardown pre-fix)", async () => {
    const { createInstanceBoot } = await import(bootPath);
    const boot = createInstanceBoot({ app: makeApp(tmpRoot), config: {} });
    expect(boot.gotTheLock).toBe(true);
    expect(typeof boot.stopInstanceLockHeartbeat).toBe("function");
  });

  it("A17-2: stopInstanceLockHeartbeat truly cancels the 60s arm (idempotent)", async () => {
    const { createInstanceBoot } = await import(bootPath);
    const boot = createInstanceBoot({ app: makeApp(tmpRoot), config: {} });
    expect(boot.stopInstanceLockHeartbeat()).toBe(true);
    expect(boot.stopInstanceLockHeartbeat()).toBe(false); // second call is a no-op
    // Two full periods: a still-armed heartbeat would recover the lock file.
    fs.rmSync(lockFile, { force: true });
    await vi.advanceTimersByTimeAsync(130_000);
    expect(fs.existsSync(lockFile)).toBe(false);
  });

  it("A17-3: releaseInstanceLock() does not get resurrected by a live heartbeat", async () => {
    const { createInstanceBoot } = await import(bootPath);
    const boot = createInstanceBoot({ app: makeApp(tmpRoot), config: {} });
    expect(fs.existsSync(lockFile)).toBe(true);

    boot.releaseInstanceLock();
    expect(fs.existsSync(lockFile)).toBe(false);

    // Pre-fix: heartbeat is still armed and re-creates the lock ("recovered").
    await vi.advanceTimersByTimeAsync(130_000);
    expect(fs.existsSync(lockFile)).toBe(false);
  });

  it("A17-4: the heartbeat handle is unref'd (never holds the event loop open)", async () => {
    const { createInstanceBoot } = await import(bootPath);
    const armed = [];
    const realSetInterval = global.setInterval;
    global.setInterval = (fn, ms) => {
      const h = realSetInterval(fn, ms);
      armed.push(h);
      return h;
    };
    try {
      createInstanceBoot({ app: makeApp(tmpRoot), config: {} });
    } finally {
      global.setInterval = realSetInterval;
    }
    expect(armed.length).toBe(1);
    // Node exposes no public "is unref'd" flag; assert the standard marker used by
    // this repo's timer pins: hasRef() false once unref() was applied.
    if (typeof armed[0].hasRef === "function") {
      expect(armed[0].hasRef()).toBe(false);
    }
  });

  it("A17-5: anti-regression — no bare dropped setInterval handle in instance-boot", () => {
    const raw = fs.readFileSync(bootPath, "utf8");
    // Comments legitimately quote the pre-fix shape, so scan CODE lines only.
    const code = raw
      .split("\n")
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
      .join("\n");
    // The exact pre-fix shape: setInterval(...).unref(); with the handle discarded.
    expect(/setInterval\([^)]*\)\s*\.unref\(\)\s*;/.test(code)).toBe(false);
    expect(code).toContain("clearInterval(_lockHeartbeatTimer)");
  });
});
