/**
 * [p50] SingletonLock collision — regression pins (launch-backlog L33).
 *
 * Pre-fix mechanism: the app kept its per-instance lock at
 *   {userData}/SingletonLock/lock   ← a DIRECTORY on the exact path Chromium needs
 *                                     for ITS singleton SYMLINK
 * so every boot logged 5 Chromium ERROR lines
 *   "readlink(.../SingletonLock) failed: Invalid argument (22)"
 *   "Failed to create .../SingletonLock: File exists (17)"
 *   "Could not open singleton lock: Is a directory (21)"
 * and Electron's second-instance focus/restore channel was permanently dead.
 *
 * Post-fix: the lock lives at {userData}/locks/instance.lock and the legacy
 * SingletonLock layout is retired at factory init by a single owner
 * (_retireLegacySingletonLockDir), deferring while a live old-layout instance
 * still holds the legacy lock.
 *
 * These pins FAIL on the pre-fix file: p50-1 finds a SingletonLock dir where
 * Chromium needs to place its symlink; p50-2 leaves the legacy dir in place.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { spawn, spawnSync } from "child_process";

const lockPath = path.resolve(__dirname, "../../main/instance-lock.js");

function makeApp(userDataDir) {
  return {
    getPath: () => userDataDir,
    on: () => {},
    quit: () => {},
    requestSingleInstanceLock: () => true,
  };
}

function deadPid() {
  const r = spawnSync(process.execPath, ["-e", "0"], { stdio: "ignore" });
  if (r.error || r.status !== 0) throw new Error("could not obtain a dead pid");
  return r.pid;
}

let tmpRoot;

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "p50-lock-"));
});

afterEach(() => {
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch (_) {
    /* best-effort tmp cleanup */
  }
});

describe("p50 SingletonLock relocation", () => {
  it("p50-1: the app lock does NOT sit on Chromium's singleton path", async () => {
    const { createInstanceLock } = await import(lockPath);
    createInstanceLock({ app: makeApp(tmpRoot), config: {} }).acquireInstanceLock();
    // Chromium must be free to place its symlink here:
    expect(fs.existsSync(path.join(tmpRoot, "SingletonLock"))).toBe(false);
    // Our lock lives at the relocated path and was acquired:
    expect(fs.existsSync(path.join(tmpRoot, "locks", "instance.lock"))).toBe(true);
  });

  it("p50-2: a legacy SingletonLock dir with a dead holder is retired at factory init", async () => {
    const legacyDir = path.join(tmpRoot, "SingletonLock");
    fs.mkdirSync(legacyDir, { recursive: true });
    fs.writeFileSync(path.join(legacyDir, "lock"), JSON.stringify({ pid: deadPid(), ts: Date.now() }));
    const { createInstanceLock } = await import(lockPath);
    createInstanceLock({ app: makeApp(tmpRoot), config: {} }).acquireInstanceLock();
    expect(fs.existsSync(legacyDir)).toBe(false); // Chromium's path is free again
    expect(fs.existsSync(path.join(tmpRoot, "locks", "instance.lock"))).toBe(true);
  });

  it("p50-3: a legacy lock held by a LIVE instance defers retirement (no mid-upgrade break)", async () => {
    const child = spawn(process.execPath, ["-e", "setTimeout(function(){},30000)"], { stdio: "ignore" });
    try {
      const legacyDir = path.join(tmpRoot, "SingletonLock");
      fs.mkdirSync(legacyDir, { recursive: true });
      fs.writeFileSync(path.join(legacyDir, "lock"), JSON.stringify({ pid: child.pid, ts: Date.now() }));
      const { createInstanceLock } = await import(lockPath);
      createInstanceLock({ app: makeApp(tmpRoot), config: {} }).acquireInstanceLock();
      // Legacy dir survives for the live old-layout holder...
      expect(fs.existsSync(legacyDir)).toBe(true);
      // ...while the new-layout lock is still acquired by us:
      expect(fs.existsSync(path.join(tmpRoot, "locks", "instance.lock"))).toBe(true);
    } finally {
      child.kill("SIGKILL");
    }
  });
});
