/**
 * AME 2026-11-09 20:43 — telegram-poll-lock.js error-path pin.
 *
 * Why this test exists: the cross-instance getUpdates lock exists to stop TWO
 * YOY instances from replying to one Telegram message twice. Every failure path
 * in it used to be a bare catch-underscore with an empty body, so the lock could stop working and the
 * only symptom would be "duplicate replies came back" with zero evidence.
 *
 * The behavioural bug pinned here: process.kill(pid, 0) throws EPERM when the
 * PID *exists* but belongs to another user (e.g. a root-launched instance).
 * The old code collapsed every throw into live=false, i.e. it stole a LIVE lock
 * and re-opened the duplicate-reply bug. EPERM must mean ALIVE.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const nodeRequire = createRequire(import.meta.url);
const SRC_F = path.resolve(__dirname, "../../chatroom/telegram-poll-lock.js");
const { applyTelegramPollLock, STALE_MS } = nodeRequire("../../chatroom/telegram-poll-lock.js");

let dir;
let lockPath;

function makeHandler() {
  class FakeTelegram {}
  applyTelegramPollLock(FakeTelegram);
  const h = new FakeTelegram();
  h.botToken = "123456:TEST-TOKEN";
  // Isolate from ~/YOY/shared/locks so the test never touches a real lock.
  h._telegramLockPath = () => lockPath;
  return h;
}

function writeLock(body) {
  fs.writeFileSync(lockPath, typeof body === "string" ? body : JSON.stringify(body));
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-poll-lock-"));
  lockPath = path.join(dir, "tg-poll-test.lock");
});

afterEach(() => {
  vi.restoreAllMocks();
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    // Bounded trail: a tempdir that cannot be removed is otherwise invisible and
    // the next shard inherits it. 200 chars stops an EBUSY stack flooding the log.
    console.error(`[tg-poll-lock] tempdir cleanup failed: ${String((e && e.message) || e).slice(0, 200)}`);
  }
});

describe("telegram poll lock — EPERM must never steal a live lock", () => {
  test("G1 EPERM probe => holder is alive, acquire refuses, file untouched", () => {
    writeLock({ pid: 999999, ts: Date.now(), name: "other-user" });
    vi.spyOn(process, "kill").mockImplementation(() => {
      const e = new Error("kill EPERM");
      e.code = "EPERM";
      throw e;
    });
    const h = makeHandler();
    expect(h._telegramLockAcquire()).toBe(false);
    expect(h._telegramLockOwned).toBe(false);
    expect(JSON.parse(fs.readFileSync(lockPath, "utf8")).pid).toBe(999999);
  });

  test("G2 ESRCH probe => holder is dead, lock is stolen", () => {
    writeLock({ pid: 999998, ts: Date.now(), name: "dead-instance" });
    vi.spyOn(process, "kill").mockImplementation(() => {
      const e = new Error("kill ESRCH");
      e.code = "ESRCH";
      throw e;
    });
    const h = makeHandler();
    expect(h._telegramLockAcquire()).toBe(true);
    expect(h._telegramLockOwned).toBe(true);
    expect(JSON.parse(fs.readFileSync(lockPath, "utf8")).pid).toBe(process.pid);
  });

  test("G3 heartbeated lock from a live PID is respected", () => {
    vi.spyOn(process, "kill").mockImplementation(() => true);
    writeLock({ pid: 424242, ts: Date.now(), name: "live-instance" });
    expect(makeHandler()._telegramLockAcquire()).toBe(false);
  });

  test("G4 corrupt lock file => treated as stale, not as a crash", () => {
    writeLock("{ not json");
    vi.spyOn(process, "kill").mockImplementation(() => true);
    const h = makeHandler();
    expect(h._telegramLockAcquire()).toBe(true);
  });

  test("G5 stale heartbeat (> STALE_MS) => lock is stolen without a probe", () => {
    writeLock({ pid: 424243, ts: Date.now() - STALE_MS - 5000, name: "stale-instance" });
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
    const h = makeHandler();
    expect(h._telegramLockAcquire()).toBe(true);
    expect(kill).not.toHaveBeenCalled();
  });

  test("G6 warn-once budget is bounded (no log flood on a 20s watchdog)", () => {
    const h = makeHandler();
    let first = 0;
    for (let i = 0; i < 200; i++) if (h._telegramLockNote("probe", "EPERM")) first++;
    expect(first).toBe(1);
    expect(h._telegramLockWarned.size).toBeLessThanOrEqual(12);
  });
});

describe("telegram poll lock — no catch clause may destroy its error again", () => {
  const src = fs.readFileSync(SRC_F, "utf8");

  test("G7 every catch clause reports, and the EPERM branch is explicit", () => {
    expect(src).not.toMatch(/catch\s*\(\s*_\s*\)\s*\{\s*\}/);
    expect(src).not.toMatch(/catch\s*\{\s*\}/);
    // Polarity pin: EPERM => ALIVE (refuse to steal). A mutation to `!==` would
    // silently turn every cross-user holder into a "dead" lock.
    expect(src).toMatch(/live = code === "EPERM"/);
    expect(src).not.toMatch(/live = code !== "EPERM"/);
    expect((src.match(/logger\.warn\(/g) || []).length).toBeGreaterThanOrEqual(4);
    expect(src).toMatch(/\[Telegram\] Poll lock write failed/);
    expect(src).toMatch(/\[Telegram\] Poll lock file unreadable/);
    expect(src).toMatch(/\[Telegram\] Poll lock release failed/);
  });

  test("G8 fail-open contract preserved: release never throws, gate still boolean", () => {
    const h = makeHandler();
    fs.rmSync(dir, { recursive: true, force: true });
    expect(() => h._telegramLockRelease()).not.toThrow();
    expect(typeof h._telegramPollLockGate()).toBe("boolean");
  });
});
