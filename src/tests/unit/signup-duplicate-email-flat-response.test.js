// signup-duplicate-email-flat-response.test.js — the duplicate guard must read the shape the REST
// endpoint ACTUALLY returns.
//
// WHY (2026-12-08 02:05 Brian, measured on the live project with the app's own SupabaseClient):
//   /auth/v1/signup for an address that already exists answers HTTP 200 with a FLAT user object:
//     { id, email, identities: [], confirmation_sent_at, user_metadata, ... }   — NO `user` wrapper,
//     NO access_token, and `confirmation_sent_at` on the stored row does not move (no email is sent).
//   The 2026-11-23 guard (#4464) read `data.user.identities` in the client and `this.client.user`
//   in the manager. Neither position exists in that response, so BOTH guards were unreachable and a
//   duplicate signup was reported as "Check your email to verify your account" — a dead end.
//
// RED on parent (78848731e): signUpBeta returns { success:false, code:"EMAIL_CONFIRM_REQUIRED" } for
//   the flat duplicate response.

import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const path = require("node:path");

const ROOT = path.resolve(__dirname, "../../..");

// The exact response the live endpoint returned for an existing address (tokens/ids removed).
function flatDuplicateBody(email) {
  return {
    app_metadata: { provider: "email", providers: ["email"] },
    aud: "authenticated",
    confirmation_sent_at: "2026-12-07T15:07:22.930352582Z",
    created_at: "2026-12-07T12:32:19.058676Z",
    email,
    id: "e1aba8ff-b018-4fa5-8e2d-74dc8ff7ae9d",
    identities: [],
    is_anonymous: false,
    phone: "",
    role: "authenticated",
    updated_at: "2026-12-07T12:32:46.173096Z",
    user_metadata: {},
  };
}

function mockFetchSequence(bodies) {
  const calls = [];
  let i = 0;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const body = bodies[Math.min(i, bodies.length - 1)];
    i += 1;
    return { ok: true, status: 200, json: async () => body };
  };
  return calls;
}

describe("duplicate signup: the FLAT response shape the REST endpoint really returns", () => {
  it("client.signUp rejects a flat duplicate body (identities at the top level) as already-exists", async () => {
    mockFetchSequence([flatDuplicateBody("taken@yoytest.io")]);
    const { SupabaseClient } = require(path.join(ROOT, "src/account/supabase-client.js"));
    const client = new SupabaseClient("https://example.supabase.co", "anon-key");
    await expect(client.signUp("taken@yoytest.io", "Valid!Password1", "Taken")).rejects.toThrow(/already exists/i);
    // No session may be applied from a duplicate response.
    expect(client.accessToken).toBeNull();
    expect(client.user).toBeNull();
  });

  it("client.signUp still accepts the wrapped shape (identities under .user)", async () => {
    mockFetchSequence([
      { user: { id: "u-existing", email: "wrapped@yoytest.io", identities: [] }, access_token: null },
    ]);
    const { SupabaseClient } = require(path.join(ROOT, "src/account/supabase-client.js"));
    const client = new SupabaseClient("https://example.supabase.co", "anon-key");
    await expect(client.signUp("wrapped@yoytest.io", "Valid!Password1", "Wrapped")).rejects.toThrow(/already exists/i);
  });

  it("a brand-new signup that needs confirmation (flat body, ONE identity, no session) is NOT a duplicate", async () => {
    const fresh = {
      ...flatDuplicateBody("fresh@yoytest.io"),
      identities: [{ id: "i1", identity_data: { email: "fresh@yoytest.io" } }],
    };
    mockFetchSequence([fresh]);
    const { SupabaseClient } = require(path.join(ROOT, "src/account/supabase-client.js"));
    const client = new SupabaseClient("https://example.supabase.co", "anon-key");
    await expect(client.signUp("fresh@yoytest.io", "Valid!Password1", "Fresh")).resolves.toMatchObject({
      email: "fresh@yoytest.io",
    });
  });

  it("signUpBeta answers EMAIL_TAKEN (not EMAIL_CONFIRM_REQUIRED) for a flat duplicate, and never upserts", async () => {
    const { AccountManager } = require(path.join(ROOT, "src/account/account-manager.js"));
    const { SupabaseClient } = require(path.join(ROOT, "src/account/supabase-client.js"));
    mockFetchSequence([flatDuplicateBody("dup.flat@yoytest.io")]);

    const upserts = [];
    const mgr = Object.create(AccountManager.prototype);
    mgr.isLoggedIn = false;
    mgr.subscription = null;
    mgr.profile = null;
    mgr.foundingMember = null;
    // The REAL client + the REAL wire body: nothing here is a hand-written stub of signUp().
    mgr.client = new SupabaseClient("https://example.supabase.co", "anon-key");
    mgr.client.upsert = async (table, row) => {
      upserts.push({ table, row });
      return { ok: true };
    };
    mgr.saveSession = () => {};
    mgr._syncAfterAuth = async () => {};
    mgr._appVersion = () => "test";

    const res = await mgr.signUpBeta("dup.flat@yoytest.io", "Valid!Password1", {
      firstName: "Dup",
      lastName: "Flat",
      gdprConsent: true,
      emailConsent: false,
    });

    expect(res.success).toBe(false);
    expect(res.code).toBe("EMAIL_TAKEN");
    expect(res.needsEmailConfirm).not.toBe(true);
    expect(String(res.error)).toMatch(/already|sign in/i);
    expect(upserts).toHaveLength(0);
  });
});
