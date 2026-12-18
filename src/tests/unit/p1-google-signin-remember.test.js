/**
 * p1-google-signin-remember.test.js — P1 "remember the Google sign-in" (2026-12-12)
 *
 * Boss pain: YOY asked the user to settle a Google sign-in (choose an account,
 * enter a password, answer a consent) and left the tab open for them. The next
 * navigation to the same site had forgotten WHY it stopped, fell through to the
 * real-profile escalation, and closed that very tab.
 *
 * Pins the promises P1 makes:
 *   1. The verdict of an attempt is remembered per origin for the life of the
 *      process. A verdict that needs the user is reported again, unchanged, and
 *      nothing is clicked a second time.
 *   2. A success or a technical failure is NOT sticky: the caller still gets
 *      P0-B's "already-attempted" and falls through to the unchanged chain.
 *   3. A restart forgets every verdict, so the tab the user acted in gets a
 *      fresh attempt.
 *   4. P0-B's promises are not loosened: the gate decides first, the result
 *      carries no new key and no address, nothing is typed.
 *
 * Runs against a scripted browser (no CDP), the same way the P0-B test does.
 */

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../../..");
const TOOLS = path.join(ROOT, "src/tools");
const MOD = path.join(TOOLS, "google-signin-escalation.js");
const mod = require(MOD);
const { attemptGoogleSignin, adviceFor, resetForTest, _internals } = mod;
const SOURCE = readFileSync(MOD, "utf8");

const SITE = "https://app.example.com/login";
const CHOOSER = "https://accounts.google.com/o/oauth2/v2/auth?client_id=x";
const HOME = "https://app.example.com/dashboard";
const RESULT_KEYS = ["attempted", "choseAccount", "ok", "reason", "route"];

/** A scripted browser: what the page probes answer, and what each click does. */
function fakeBrowser(opts = {}) {
  const b = { tabs: [{ id: "site", url: opts.url || SITE }], clicks: 0 };
  const { findGoogleButtonInPage } = _internals;
  const io = {
    page: async (probe) =>
      probe === findGoogleButtonInPage
        ? opts.button || { found: true, x: 10, y: 20, kind: "button" }
        : opts.chooser || { state: "one-account", count: 1, x: 5, y: 6 },
    click: async () => {
      b.clicks += 1;
      if (opts.onClick) opts.onClick(b, b.clicks);
      return true;
    },
    currentUrl: async () => b.tabs[0].url,
    listPages: async () => b.tabs.slice(),
    switchTo: async () => true,
    gate: async () => opts.verdict || { ok: true, onChooser: false },
    activeTabId: () => "site",
    sleep: async () => {},
    waits: { popup: 200, leave: 200, settle: 5, poll: 1 },
  };
  return { b, io };
}

/** Click 1 opens the chooser, click 2 (the one account) lands on the site. */
const signedIn = (x, n) => {
  if (n === 1) x.tabs[0].url = CHOOSER;
  if (n === 2) x.tabs[0].url = HOME;
};

/** A browser that already sits on the chooser and shows the given reading. */
const onChooser = (chooser) => fakeBrowser({ url: CHOOSER, chooser });

const call = (io, target = SITE) => attemptGoogleSignin({ targetUrl: target, wallUrl: SITE, io });

beforeEach(() => resetForTest());
afterEach(() => resetForTest());

// Every verdict that comes with advice for the user.
const USER_VERDICTS = [
  ["multiple-accounts", { state: "multiple-accounts", count: 2 }],
  ["password-required", { state: "password" }],
  ["consent-required", { state: "consent" }],
  ["google-page-timeout", { state: "unreadable" }],
];

describe("P1: a verdict that needs the user is remembered, not re-asked or escalated", () => {
  for (const [reason, chooser] of USER_VERDICTS) {
    it(`P1-1 [${reason}]: a second call reports the same verdict again and clicks nothing`, async () => {
      const { b, io } = onChooser(chooser);
      expect(await call(io)).toMatchObject({ attempted: true, ok: false, reason });
      const second = await call(io);
      expect(second).toMatchObject({ attempted: true, ok: false, reason });
      expect(b.clicks).toBe(0);
    });
  }

  it("P1-2: the reported-again verdict still carries the advice, so the owner ends there", async () => {
    const { io } = onChooser({ state: "multiple-accounts", count: 2 });
    await call(io);
    const second = await call(io);
    expect(adviceFor(second.reason)).toMatch(/Ask the user ONCE/);
  });

  it("P1-3: only a verdict with advice is a user verdict — technical failures have none", () => {
    for (const reason of _internals.HUMAN_REASONS) expect(adviceFor(reason)).not.toBe("");
    for (const reason of ["no-google-button", "google-tab-not-found", "error", "input-domain-unavailable"]) {
      expect(adviceFor(reason)).toBe("");
    }
  });
});

describe("P1: only a verdict that needs the user is sticky", () => {
  it("P1-4: after a success the second call is still P0-B's already-attempted", async () => {
    const { io } = fakeBrowser({ onClick: signedIn });
    expect(await call(io)).toMatchObject({ attempted: true, ok: true });
    expect(await call(io)).toEqual({ attempted: false, reason: "already-attempted" });
  });

  it("P1-5: after a technical failure the second call is already-attempted as well", async () => {
    const { io } = fakeBrowser({ button: { found: false } });
    expect(await call(io)).toMatchObject({ attempted: true, ok: false, reason: "no-google-button" });
    expect(await call(io)).toEqual({ attempted: false, reason: "already-attempted" });
  });

  it("P1-6: another origin is not affected by the first one's verdict", async () => {
    const { io } = onChooser({ state: "multiple-accounts", count: 2 });
    await call(io);
    const other = await call(io, "https://other.example.net/");
    expect(other).toMatchObject({ attempted: true, ok: false, reason: "multiple-accounts" });
  });

  it("P1-7: a restart forgets the verdict — the tab the user acted in gets a fresh attempt", async () => {
    const { io } = onChooser({ state: "multiple-accounts", count: 2 });
    expect(await call(io)).toMatchObject({ attempted: true, ok: false });
    resetForTest();
    // The user picked their account in the open tab: the next attempt sails through.
    const fresh = fakeBrowser({ onClick: signedIn });
    expect(await call(fresh.io)).toMatchObject({ attempted: true, ok: true });
  });
});

describe("P1: P0-B's promises are not loosened", () => {
  it("P1-8: a reported-again verdict adds no key and no address", async () => {
    const { io } = onChooser({ state: "multiple-accounts", count: 2 });
    await call(io);
    const second = await call(io);
    for (const key of Object.keys(second)) expect(RESULT_KEYS).toContain(key);
    expect(JSON.stringify(second)).not.toMatch(/@|accounts\.google\.com|data-identifier/);
  });

  it("P1-9: the gate still decides first — a refused site is never attempted or remembered", async () => {
    const refused = fakeBrowser({ url: CHOOSER, verdict: { ok: false, reason: "disabled" } });
    expect(await call(refused.io)).toEqual({ attempted: false, reason: "disabled" });
    expect((await call(refused.io)).attempted).toBe(false);
    const allowed = onChooser({ state: "multiple-accounts", count: 2 });
    expect(await call(allowed.io)).toMatchObject({ attempted: true, ok: false, reason: "multiple-accounts" });
  });

  it("P1-10: the module still types nothing", () => {
    expect(SOURCE).not.toMatch(/insertText|dispatchKeyEvent|Input\.insertText/);
  });
});
