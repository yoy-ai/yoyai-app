// @vitest-environment jsdom
// [Settings sweep 2026-12-07, item 5 — second red] "Check Now" gives the user no result.
//
// WHY (measured on an isolated instance on 30b3173c3, real click on the Settings → Account
// "Check Now" button): after the click there is no message at all telling the user what happened.
// Root cause, read in the source: `checkForUpdates()` in account-billing.js awaited
// `window.YOY.checkForUpdates()` and threw the return value away. The `check-for-updates` IPC
// already answers a truthful shape — { available, version, reason } with reason ∈
// "up-to-date" | "update-found" | "dev-skipped", pinned by update-check-truth.test.js — so the
// app KNOWS the answer and never shows it. Whether an update exists or not, the user sees the
// same thing: nothing.
//
// This pins the other half of the version card. #4997 fixed the pill ("YOY Version —" forever);
// this fixes the button next to it.
//
// Harness intent: run the REAL handler from account-billing.js (no reimplementation) against a
// fake `window.YOY.checkForUpdates` that answers each documented shape, and read what the user
// is told. `showToast` is a recorder, so the test proves exactly which message is on screen.
import { describe, it, expect, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const open = [];

function boot(ipcAnswer, opts = {}) {
  const dom = new JSDOM(
    `<!doctype html><html lang="en"><body><div class="app"></div>
      <div id="acc-edit-panel" style="display:none"></div>
      <button id="acc-edit-btn">Edit Profile</button></body></html>`,
    { runScripts: "outside-only", url: "https://yoy.test/" },
  );
  const w = dom.window;
  open.push(w);

  const toasts = [];
  w.showToast = (msg, type) => toasts.push({ msg: String(msg), type: type || "" });

  w.YOY = {
    checkForUpdates: async () => {
      if (opts.throw) throw new Error("boom");
      return ipcAnswer;
    },
  };
  // [2026-12-12 re-anchor, Brian] acc-check-now-result.test.js — guard refresh for src/renderer/js/account-billing.js
  // (534 -> 458 lines, 20721 -> 18362 bytes): the dead paid-plan entry points openPricingPage() /
  // openBillingPortal() / cancelSubscription() / inviteFamilyMember() and their window exports were deleted with the
  // pricing page (Boss ruling 16:34: no paid plan for now; Pro is redone from scratch later). Pure deletion of code
  // this test does not exercise; every assertion below is unchanged.
  w.eval(readFileSync("src/renderer/js/account-billing.js", "utf8"));
  return { w, toasts };
}

// The messages a user must be able to tell apart. Matched as substrings so wording can be
// polished later without breaking the pin — what is pinned is that EACH outcome gets its OWN
// visible result, not the exact prose.
const UP_TO_DATE = /up to date|latest version/i;
const FOUND = /update available|new version|update found|version \d/i;
const SKIPPED = /not available|development|dev mode|skipped|can't check|cannot check/i;
const FAILED = /failed|error|try again/i;

afterEach(() => {
  while (open.length) open.pop().close();
});

describe("Check Now tells the user the result (account-billing.js checkForUpdates)", () => {
  it("G1 (control): the handler exists on window and is callable", () => {
    const { w } = boot({ available: false, version: undefined, reason: "up-to-date" });
    expect(typeof w.checkForUpdates).toBe("function");
  });

  it("G2: up-to-date → a result toast is shown, not just 'Checking for updates...'", async () => {
    const { w, toasts } = boot({ available: false, version: undefined, reason: "up-to-date" });
    await w.checkForUpdates();
    const results = toasts.filter((t) => !/checking/i.test(t.msg));
    expect(results.length, "no result toast — only the 'Checking...' toast was shown").toBeGreaterThan(0);
    expect(results[results.length - 1].msg).toMatch(UP_TO_DATE);
  });

  it("G3: update found → the result names the update and shows the version", async () => {
    const { w, toasts } = boot({ available: true, version: "1.7.2", reason: "update-found" });
    await w.checkForUpdates();
    const results = toasts.filter((t) => !/checking/i.test(t.msg));
    expect(results.length, "no result toast — only the 'Checking...' toast was shown").toBeGreaterThan(0);
    expect(results[results.length - 1].msg).toMatch(FOUND);
    expect(results[results.length - 1].msg).toContain("1.7.2");
  });

  it("G4: dev-skipped → says so, and never claims an update", async () => {
    const { w, toasts } = boot({ available: false, version: undefined, reason: "dev-skipped", skipped: true });
    await w.checkForUpdates();
    const results = toasts.filter((t) => !/checking/i.test(t.msg));
    expect(results.length, "no result toast — only the 'Checking...' toast was shown").toBeGreaterThan(0);
    const last = results[results.length - 1];
    expect(last.msg).toMatch(SKIPPED);
    expect(last.msg).not.toMatch(/update available|new version/i);
  });

  it("G5: IPC answered { error } → a failure toast is shown", async () => {
    const { w, toasts } = boot({ available: false, error: "offline" });
    await w.checkForUpdates();
    const results = toasts.filter((t) => !/checking/i.test(t.msg));
    expect(results.length, "no result toast — only the 'Checking...' toast was shown").toBeGreaterThan(0);
    expect(results[results.length - 1].msg).toMatch(FAILED);
  });

  it("G6 (control): a thrown error still reaches the existing failure toast", async () => {
    const { w, toasts } = boot(null, { throw: true });
    await w.checkForUpdates();
    expect(toasts.some((t) => /failed/i.test(t.msg))).toBe(true);
  });
});
