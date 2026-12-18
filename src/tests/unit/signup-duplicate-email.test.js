// signup-duplicate-email.test.js — a second signup with an existing email must not report success.
//
// WHY (2026-11-23, ledger A1 account:signup-duplicate-email, Eric, FAIL @05:29 on inst-a1-dup@9373):
//   signup #1 dup.a1.uat.1912@yoytest.io -> "Welcome to YOY Beta! Check your email to verify"
//   signup #2 with the SAME email        -> the IDENTICAL success message. Zero duplicate rejection.
//
// The cause is the auth provider, not our form: Supabase's /auth/v1/signup deliberately obfuscates an existing
// address (account-enumeration protection). It answers 200 with a user whose `identities` array is EMPTY and no
// session. Our signUpBeta only looked at `success`, so it printed the welcome message and told the user to check
// an inbox that will never receive anything.
//
// The documented signal for "this address already exists" is `user.identities.length === 0`. This test pins it:
// duplicate => success:false + code EMAIL_TAKEN, and NO profile upsert for a user we did not create.
//
// RED on parent: signUpBeta returns {success:true} for an empty-identities user and upserts a profile.

import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = "../../..";

function loadAccountManager() {
  // account-manager pulls in electron-ish modules at import time; stub the ones it touches so the
  // unit test runs in plain node. We only exercise signUpBeta's decision logic.
  const path = require("node:path");
  const { AccountManager } = require(path.resolve(__dirname, ROOT, "src/account/account-manager.js"));
  return AccountManager;
}

describe("beta signup: duplicate email", () => {
  it("an empty identities array means 'account already exists' and must not be reported as success", async () => {
    const AccountManager = loadAccountManager();
    const upserts = [];
    const mgr = Object.create(AccountManager.prototype);
    mgr.isLoggedIn = false;
    mgr.subscription = null;
    mgr.profile = null;
    mgr.foundingMember = null;
    mgr.client = {
      accessToken: null,
      user: { id: "u-existing", email: "dup@yoytest.io", identities: [] },
      signUp: async () => ({ user: { id: "u-existing", email: "dup@yoytest.io", identities: [] } }),
      upsert: async (table, row) => {
        upserts.push({ table, row });
        return { ok: true };
      },
    };
    mgr.saveSession = () => {};
    mgr._syncAfterAuth = async () => {};
    mgr._appVersion = () => "test";

    const res = await mgr.signUpBeta("dup@yoytest.io", "pw", {
      firstName: "A",
      lastName: "B",
      gdprConsent: true,
      emailConsent: false,
    });

    expect(res.success).toBe(false);
    expect(res.code).toBe("EMAIL_TAKEN");
    expect(String(res.error)).toMatch(/already|sign in/i);
    expect(upserts.length).toBe(0); // we did not create this account, so we must not touch its profile
  });

  it("a normal new signup (one identity) still succeeds and upserts the beta profile", async () => {
    const AccountManager = loadAccountManager();
    const upserts = [];
    const mgr = Object.create(AccountManager.prototype);
    mgr.isLoggedIn = false;
    mgr.client = {
      accessToken: null,
      user: { id: "u-new", email: "new@yoytest.io", identities: [{ id: "i1" }] },
      // the real client applies the session inside signUp(); mirror that so the upsert lane is reachable
      signUp: async () => {
        mgr.client.accessToken = "tok-new";
        return { user: { id: "u-new", email: "new@yoytest.io", identities: [{ id: "i1" }] } };
      },
      upsert: async (table, row) => {
        upserts.push({ table, row });
        return { ok: true };
      },
    };
    mgr.saveSession = () => {};
    mgr._syncAfterAuth = async () => {};
    mgr._appVersion = () => "test";

    const res = await mgr.signUpBeta("new@yoytest.io", "pw", {
      firstName: "N",
      lastName: "E",
      gdprConsent: true,
      emailConsent: false,
    });

    expect(res.success).toBe(true);
    expect(upserts.length).toBe(1);
    expect(upserts[0].table).toBe("user_profiles");
  });
});
