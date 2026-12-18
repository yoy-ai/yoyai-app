import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

/**
 * 14-day login wall (Boss 2026-12-06 / Charles relay 2026-12-07).
 *
 * The rule being pinned:
 *   - Early access is FREE and UNLIMITED. No quota, no meter, no paywall.
 *   - After a user has genuinely used YOY for 14 days we ASK them to sign in.
 *     "Used" = their first Deep Task, NOT opening the app — a user who only
 *     looks around must never be punished for it.
 *   - It is an ASK, never a wall: nothing is ever blocked.
 *   - HQ agents are exempt.
 */

const DAY = 24 * 60 * 60 * 1000;
const T0 = 1792480000000;

const mod = () => require("../../account/login-wall.js");
const { LoginWall, GRACE_DAYS, FILE_NAME } = mod();

let dir;

function makeWall(opts = {}) {
  const { now, ...rest } = opts;
  return new LoginWall({ dir, now: typeof now === "function" ? now : () => now ?? T0, ...rest });
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-login-wall-"));
  mod()._resetShared();
});

afterEach(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
  mod()._resetShared();
});

// ── the number ──────────────────────────────────────────────────────────────
describe("the grace period", () => {
  it("is 14 days", () => {
    expect(GRACE_DAYS).toBe(14);
  });
});

// ── the clock never starts on app-open ──────────────────────────────────────
describe("clock start", () => {
  it("does not start when the app merely opens", () => {
    const w = makeWall();
    const s = w.evaluate({ signedIn: false, isHq: false });
    expect(s.ask).toBe(false);
    expect(s.reason).toBe("no-clock");
    expect(w.getFirstDeepTaskAt()).toBeNull();
  });

  it("starts on the first Deep Task and is written to disk", () => {
    const w = makeWall();
    w.noteDeepTask();
    expect(w.getFirstDeepTaskAt()).toBe(T0);
    // resolveAppDataDir(dir) returns the explicit dir itself (same as signup-funnel.js),
    // so state lands directly in <dir>/<FILE_NAME>.
    const file = path.join(dir, FILE_NAME);
    expect(fs.existsSync(file)).toBe(true);
    expect(JSON.parse(fs.readFileSync(file, "utf8")).firstDeepTaskAt).toBe(T0);
  });

  it("is idempotent: a second Deep Task never restarts the clock", () => {
    const w = makeWall({ now: T0 });
    w.noteDeepTask();
    w._now = () => T0 + 5 * DAY;
    w.noteDeepTask();
    expect(w.getFirstDeepTaskAt()).toBe(T0);
  });

  it("survives a restart (re-read from disk)", () => {
    makeWall().noteDeepTask();
    const fresh = new LoginWall({ dir, now: () => T0 + 20 * DAY });
    expect(fresh.getFirstDeepTaskAt()).toBe(T0);
  });

  it("ignores a junk state file instead of throwing", () => {
    const file = path.join(dir, FILE_NAME);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{not json");
    const w = makeWall();
    expect(w.getFirstDeepTaskAt()).toBeNull();
    expect(w.evaluate({ signedIn: false, isHq: false }).ask).toBe(false);
  });

  it("ignores a clock from the future (clock tampering / bad system date)", () => {
    const w = makeWall({ now: T0 });
    w.noteDeepTask();
    const earlier = new LoginWall({ dir, now: () => T0 - DAY });
    expect(earlier.evaluate({ signedIn: false, isHq: false }).reason).toBe("no-clock");
  });
});

// ── the decision ────────────────────────────────────────────────────────────
describe("evaluate", () => {
  it("does not ask on day 13 of real use", () => {
    makeWall({ now: T0 }).noteDeepTask();
    const w = makeWall({ now: T0 + 13 * DAY });
    const s = w.evaluate({ signedIn: false, isHq: false });
    expect(s.ask).toBe(false);
    expect(s.daysLeft).toBe(1);
  });

  it("asks on day 14 of real use", () => {
    makeWall({ now: T0 }).noteDeepTask();
    const w = makeWall({ now: T0 + 14 * DAY });
    const s = w.evaluate({ signedIn: false, isHq: false });
    expect(s.ask).toBe(true);
    expect(s.reason).toBe("grace-over");
    expect(s.daysLeft).toBe(0);
  });

  it("never blocks, whatever the state", () => {
    makeWall({ now: T0 }).noteDeepTask();
    const w = makeWall({ now: T0 + 400 * DAY });
    const s = w.evaluate({ signedIn: false, isHq: false });
    expect(s.blocking).toBe(false);
    expect(w.shouldBlock()).toBe(false);
  });

  it("never asks a user who is already signed in", () => {
    makeWall({ now: T0 }).noteDeepTask();
    const w = makeWall({ now: T0 + 30 * DAY });
    expect(w.evaluate({ signedIn: true, isHq: false }).ask).toBe(false);
    expect(w.evaluate({ signedIn: true, isHq: false }).reason).toBe("signed-in");
  });

  it("exempts HQ agents", () => {
    makeWall({ now: T0 }).noteDeepTask();
    const w = makeWall({ now: T0 + 30 * DAY });
    const s = w.evaluate({ signedIn: false, isHq: true });
    expect(s.ask).toBe(false);
    expect(s.reason).toBe("hq-exempt");
  });

  it("always speaks: every verdict carries a non-empty human sentence", () => {
    makeWall({ now: T0 }).noteDeepTask();
    const w = makeWall({ now: T0 + 30 * DAY });
    for (const ctx of [
      { signedIn: false, isHq: false },
      { signedIn: true, isHq: false },
      { signedIn: false, isHq: true },
    ]) {
      expect(String(w.evaluate(ctx).copy).trim().length).toBeGreaterThan(0);
    }
  });
});

// ── the ask is not a nag ────────────────────────────────────────────────────
describe("re-asking", () => {
  it("asks once per app session, not on every boot tick", () => {
    makeWall({ now: T0 }).noteDeepTask();
    const w = makeWall({ now: T0 + 20 * DAY });
    expect(w.evaluate({ signedIn: false, isHq: false }).ask).toBe(true);
    expect(w.evaluate({ signedIn: false, isHq: false }).ask).toBe(false);
    expect(w.evaluate({ signedIn: false, isHq: false }).reason).toBe("already-asked");
  });

  it("a new session asks again", () => {
    makeWall({ now: T0 }).noteDeepTask();
    makeWall({ now: T0 + 20 * DAY }).evaluate({ signedIn: false, isHq: false });
    const next = new LoginWall({ dir, now: () => T0 + 20 * DAY + 60_000 });
    expect(next.evaluate({ signedIn: false, isHq: false }).ask).toBe(true);
  });

  it('"later" is honoured: no re-ask inside the same session', () => {
    makeWall({ now: T0 }).noteDeepTask();
    const w = makeWall({ now: T0 + 20 * DAY });
    w.evaluate({ signedIn: false, isHq: false });
    w.recordLater();
    expect(w.evaluate({ signedIn: false, isHq: false }).ask).toBe(false);
  });
});

// ── shared instance ─────────────────────────────────────────────────────────
describe("shared instance", () => {
  it("getSharedLoginWall returns the same object", () => {
    expect(mod().getSharedLoginWall()).toBe(mod().getSharedLoginWall());
  });
});
