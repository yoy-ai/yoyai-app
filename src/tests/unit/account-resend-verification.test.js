/**
 * A1 account:signin — resend-verification phantom-API fix (2026-11-22)
 *
 * ROOT CAUSE (row 268): the account-resend-verification IPC handler was
 * written against AccountManager APIs that never existed — getCurrentSession()
 * and resendVerificationEmail() — so EVERY invocation threw
 * "accountManager.getCurrentSession is not a function" and was swallowed into
 * the failure envelope. The resend door has never worked, for any user.
 *
 * Fix: route through the real session accessor (client.user.email) and the
 * tested W148 sendMagicLink primitive (re-sends confirmation email for
 * unconfirmed accounts; magic-link login for confirmed ones).
 *
 * These tests are RED against the old handler (TypeError envelope) and GREEN
 * after the rewire.
 */
import { describe, it, expect } from "vitest";

const REPO = process.cwd();
const Module = require("module");

// ── electron mock (repo-proven Module._load pattern, cf. u-b1-close-account) ─
const registry = {};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") {
    return {
      ipcMain: {
        handle: (ch, fn) => {
          registry[ch] = fn;
        },
      },
    };
  }
  return origLoad.apply(this, arguments);
};

const { registerAccountHandlers } = require(REPO + "/src/account/main-ipc-handlers.js");

function makeAM(overrides = {}) {
  return {
    client: {
      accessToken: "tok_abc",
      url: "https://proj.supabase.co",
      user: { email: "fay@uat.test" },
    },
    sendMagicLink: async () => ({ success: true }),
    ...overrides,
  };
}

describe("account-resend-verification — real APIs, no phantom calls", () => {
  it("resends via sendMagicLink with the account email and returns success", async () => {
    const calls = [];
    const am = makeAM({
      sendMagicLink: async (email) => {
        calls.push(email);
        return { success: true };
      },
    });
    registerAccountHandlers(am);
    const res = await registry["account-resend-verification"]();
    expect(res.success).toBe(true);
    expect(calls).toEqual(["fay@uat.test"]);
  });

  it("fails soft with Not signed in (no TypeError) when there is no user/session", async () => {
    registerAccountHandlers(makeAM({ client: { accessToken: null, url: "https://proj.supabase.co", user: null } }));
    const res = await registry["account-resend-verification"]();
    expect(res.success).toBe(false);
    expect(String(res.error).toLowerCase()).not.toContain("is not a function");
  });
});
