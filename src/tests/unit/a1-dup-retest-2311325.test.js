// a1-dup-retest-2311325.test.js — RETEST pin for ledger A1 account:signup-duplicate-email
//
// The guard (832b8e884, PR #4464) is merged in main. Charles 12:47: the job is RETEST on a
// build containing it — signup TWICE with the same email, assert the 2nd returns code
// EMAIL_TAKEN and the profile upsert count stays 1. Paste the two raw returns.
//
// Simulation follows Supabase's DOCUMENTED obfuscation: the 2nd /auth/v1/signup for an
// existing address answers 200 with `identities: []` and no session (account-enumeration
// protection). That is exactly the shape the live instance inst-a1-dup@9373 returned at
// 05:29 when the bug reproduced.

import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const path = require("node:path");
const { AccountManager } = require(
  path.resolve(__dirname, "../../..", "src/account/account-manager.js")
);

function makeManager(realisticSupabase) {
  const mgr = Object.create(AccountManager.prototype);
  mgr.isLoggedIn = false;
  mgr.subscription = null;
  mgr.profile = null;
  mgr.foundingMember = null;
  const upserts = [];
  mgr.client = {
    accessToken: null,
    user: null,
    signUp: async (email) => realisticSupabase.signUp(email),
    upsert: async (table, row) => {
      upserts.push({ table, row });
      return { ok: true };
    },
  };
  mgr.saveSession = () => {};
  mgr._syncAfterAuth = async () => {};
  mgr._appVersion = () => "retest-1325";
  return { mgr, upserts };
}

// Mirrors the real server: first signup creates + returns a session; the SAME email again
// answers 200 with identities:[] and NO session — the documented "already registered" shape.
function makeRealisticSupabase() {
  const store = new Map();
  return {
    signUp: async (email) => {
      if (!store.has(email)) {
        store.set(email, { id: "u-" + store.size, email, identities: [{ id: "i1" }] });
        const u = store.get(email);
        return { user: u }; // caller applies session from user
      }
      // existing address: obfuscated 200, empty identities, no session
      return { user: { id: "obfuscated", email, identities: [] } };
    },
  };
}

describe("A1 retest 23-11 13:25 — duplicate signup on a build containing 832b8e884", () => {
  it("signup #1 succeeds, signup #2 same email => EMAIL_TAKEN, upserts stay 1", async () => {
    const supa = makeRealisticSupabase();
    const { mgr, upserts } = makeManager({
      signUp: async (email) => {
        const res = await supa.signUp(email);
        if (res.user?.identities?.length > 0) {
          mgr.client.user = res.user;
          mgr.client.accessToken = "tok-" + res.user.id; // session lane like the real client
        } else {
          mgr.client.user = res.user;
          mgr.client.accessToken = null; // no session for an existing address
        }
        return res;
      },
    });

    const PROFILE = { firstName: "Retest", lastName: "A1", gdprConsent: true, emailConsent: false };
    const first = await mgr.signUpBeta("dup.retest.1325@yoytest.io", "pw-1325", PROFILE);
    const second = await mgr.signUpBeta("dup.retest.1325@yoytest.io", "pw-1325", PROFILE);

    // eslint-disable-next-line no-console
    console.log("RAW-RETURN #1:", JSON.stringify(first));
    // eslint-disable-next-line no-console
    console.log("RAW-RETURN #2:", JSON.stringify(second));

    expect(first.success).toBe(true);
    expect(second.success).toBe(false);
    expect(second.code).toBe("EMAIL_TAKEN");
    expect(upserts.length).toBe(1); // profile upsert count stays 1 — the 2nd attempt upserted nothing
    expect(upserts[0].row.email_consent).toBe(false);
  });
});
