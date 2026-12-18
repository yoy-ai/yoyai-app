/**
 * [2026-11-01] `account-facebook-sign-in` — parity, proved by RUNNING the
 * registration instead of grepping for it.
 *
 * HISTORY (this file used to be the bug):
 *   The 2026-11-01 "IPC surface audit" grepped for the literal string
 *   `ipcMain.handle("account-facebook-sign-in"` and found nothing, and concluded
 *   the button was dead (`No handler registered`). It was not: W123
 *   (fd9e6a3ec) registers every social channel from ONE loop —
 *   `ipcMain.handle(\`account-${provider}-sign-in\`, …)` over SOCIAL_PROVIDERS,
 *   which has contained "facebook" since that commit, with
 *   `AccountManager.signInWithFacebook()` behind it. A template literal is
 *   invisible to a literal grep; that false positive is already documented as
 *   false-positive class 4 in ipc-channel-parity.test.js.
 *
 *   The "fix" that followed (0c8fc66f2) hand-registered the same channel again
 *   at the TOP of registerAccountHandlers. In real Electron `ipcMain.handle`
 *   throws `Attempted to register a second handler for '<channel>'` on a
 *   duplicate, so registration aborted mid-function: `account-send-magic-link`
 *   and `account-verify-magic-link` (the W148 signup route) never registered,
 *   and — because initAccountSystem calls this inside one big try — billing,
 *   entitlement and referral IPC after it were skipped too, leaving a single
 *   console.error behind. W123 D4 went red: main was Red.
 *
 * WHAT THIS TEST DOES NOW: it executes `registerAccountHandlers` against an
 * ipcMain that throws on duplicates exactly like Electron, then compares the
 * channels the preload really invokes against the channels really registered.
 * It is the audit the fleet wanted, and it cannot be fooled by a template
 * literal, a wrapper helper, or a multi-line call.
 */

import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../../..");

const h = vi.hoisted(() => {
  const registered = new Map();
  const duplicates = [];
  const ipcMain = {
    handle(channel, fn) {
      if (registered.has(channel)) {
        duplicates.push(channel);
        throw new Error(`Attempted to register a second handler for '${channel}'`);
      }
      registered.set(channel, fn);
    },
    on() {},
    once() {},
    removeHandler() {},
    removeAllListeners() {},
  };
  return { registered, duplicates, ipcMain };
});

/**
 * Swap the real `electron` module for the fake BEFORE the handler module is
 * required. `vi.mock` does not reach a `require("electron")` inside a CJS
 * module here, so the fake is placed in require.cache for its real path.
 */
const ELECTRON_PATH = require.resolve("electron");
let savedElectron;
function installFakeElectron() {
  savedElectron = require.cache[ELECTRON_PATH];
  require.cache[ELECTRON_PATH] = {
    id: ELECTRON_PATH,
    filename: ELECTRON_PATH,
    loaded: true,
    exports: { ipcMain: h.ipcMain, app: {}, shell: {}, BrowserWindow: {} },
  };
}

let SOCIAL_PROVIDERS;
let registerAccountHandlers;
beforeAll(() => {
  installFakeElectron();
  ({ SOCIAL_PROVIDERS } = require("../../account/account-manager.js"));
  ({ registerAccountHandlers } = require("../../account/main-ipc-handlers.js"));
});
afterAll(() => {
  if (savedElectron) require.cache[ELECTRON_PATH] = savedElectron;
  else delete require.cache[ELECTRON_PATH];
});

/** Any property the handlers read at registration time resolves to an async no-op. */
function fakeAccountManager() {
  return new Proxy(
    {},
    {
      get(target, prop) {
        if (typeof prop === "symbol") return undefined;
        if (!(prop in target)) target[prop] = vi.fn(async () => ({ success: true }));
        return target[prop];
      },
    },
  );
}

/** Channels the preload really invokes (the account surface lives in both files). */
const PRELOAD_FILES = ["src/preload.js", "src/preload-parts/memory-account.js"];
function preloadInvokes() {
  const out = new Set();
  for (const rel of PRELOAD_FILES) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    const matches = src.matchAll(/ipcRenderer\.invoke\(\s*["']([^"']+)["']/g);
    for (const m of matches) out.add(m[1]);
  }
  return out;
}

describe("account IPC parity, proved by executing the registration", () => {
  it("registers without a duplicate-handler throw (Electron throws on a re-handle)", () => {
    expect(() => registerAccountHandlers(fakeAccountManager())).not.toThrow();
    expect(h.duplicates).toEqual([]);
  });

  it("wires every social provider through the one loop, facebook included", () => {
    expect(SOCIAL_PROVIDERS).toContain("facebook");
    for (const provider of SOCIAL_PROVIDERS) {
      expect(h.registered.has(`account-${provider}-sign-in`)).toBe(true);
    }
  });

  it("still registers the channels that died behind the duplicate (W148 email link)", () => {
    expect(h.registered.has("account-send-magic-link")).toBe(true);
    expect(h.registered.has("account-verify-magic-link")).toBe(true);
  });

  it("every social sign-in the preload invokes has a handler (both directions agree)", () => {
    const invokes = preloadInvokes();
    // Floor: a degraded scan must fail loudly, not pass vacuously.
    expect(invokes.size).toBeGreaterThan(10);
    const ghosts = SOCIAL_PROVIDERS.map((p) => `account-${p}-sign-in`).filter(
      (c) => invokes.has(c) && !h.registered.has(c),
    );
    expect(invokes).toContain("account-facebook-sign-in");
    expect(ghosts).toEqual([]);
  });
});
