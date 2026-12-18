/**
 * W-LOGOUT — signOut must only revoke THIS device's session
 * =========================================================
 * Bug being pinned: `_signOutBg()` POSTed `/auth/v1/logout` with no `scope`.
 * Supabase Auth treats a missing scope as `global`:
 *   internal/api/logout.go — `scope := LogoutGlobal` ... case "", "global": LogoutGlobal
 * and the default branch calls `models.Logout(tx, u.ID)`, revoking EVERY refresh
 * token the user owns. Signing out on one machine killed the sessions of every
 * other machine signed in to the same account (they fail on next refresh with
 * "Refresh Token Not Found").
 *
 * `?scope=local` calls `models.LogoutSession(tx, s.ID)` instead — only the
 * session that sent the request is revoked.
 *
 * Refs: supabase/auth internal/api/logout.go; docs guide "Sign out and scopes".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { SupabaseClient } = require("../../account/supabase-client.js");

const BASE = "https://example.supabase.co";
const ANON = "anon-key";

function mockRes({ ok = true, status = 204 } = {}) {
  return { ok, status, json: async () => ({}), text: async () => "" };
}

let fetchMock;

beforeEach(() => {
  fetchMock = vi.fn(async () => mockRes());
  globalThis.fetch = fetchMock;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

function signedInClient() {
  const client = new SupabaseClient(BASE, ANON);
  client.accessToken = "access-token-A";
  client.refreshToken = "refresh-token-A";
  client.user = { id: "user-1" };
  return client;
}

function logoutCall() {
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [url, opts] = fetchMock.mock.calls[0];
  return { url: new URL(url), opts };
}

describe("W-LOGOUT — signOut revokes only the current session (scope=local)", () => {
  it("sends scope=local on the logout request", async () => {
    const client = signedInClient();
    await client.signOut();

    const { url, opts } = logoutCall();
    expect(url.pathname).toBe("/auth/v1/logout");
    expect(url.searchParams.get("scope")).toBe("local");
    expect(opts.method).toBe("POST");
  });

  it("still authenticates the logout call with this session's tokens", async () => {
    const client = signedInClient();
    await client.signOut();

    const { opts } = logoutCall();
    expect(opts.headers.apikey).toBe(ANON);
    expect(opts.headers.Authorization).toBe("Bearer access-token-A");
  });

  it("clears the local session even when the server revocation fails", async () => {
    fetchMock.mockResolvedValueOnce(mockRes({ ok: false, status: 500 }));
    const client = signedInClient();
    await client.signOut();

    expect(client.accessToken).toBeNull();
    expect(client.refreshToken).toBeNull();
    expect(client.user).toBeNull();
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe("Bearer access-token-A");
  });

  it("still clears the local session when the network is down", async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    });
    const client = signedInClient();
    await client.signOut();

    expect(client.accessToken).toBeNull();
    expect(client.refreshToken).toBeNull();
    expect(client.user).toBeNull();
  });

  it("makes no network call when there is no session to revoke", async () => {
    const client = new SupabaseClient(BASE, ANON);
    await client.signOut();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(client.accessToken).toBeNull();
  });
});
