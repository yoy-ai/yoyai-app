/**
 * W102 — Passwordless magic link / OTP on SupabaseClient (Bible §3, §9.2)
 * ======================================================================
 * The 14-day trial is MACHINE-bound, not email-bound, so email exists only for
 * continuity and must never become a gate. These tests pin the two properties
 * that make that safe:
 *   1. FRICTIONLESS  — no password ever leaves the app; invalid input is
 *      rejected locally with human copy instead of a useless round-trip.
 *   2. NEVER THROWS  — a dead network, a 429 or a 500 returns a result object,
 *      because the funnel calls this from boot where an exception is a crash.
 * Plus the anti-re-trial rule: machineId must never be sent to the account.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const { SupabaseClient } = require("../../account/supabase-client.js");
const { SignupFunnel } = require("../../account/signup-funnel.js");

const BASE = "https://example.supabase.co";
const ANON = "anon-key";
const EMAIL = "Andy@Example.COM";

/** Minimal Response stand-in — _safeFetch only needs ok/status/headers/json. */
function mockRes({ ok = true, status = 200, body = {}, headers = {} } = {}) {
  return {
    ok,
    status,
    headers: { get: (k) => headers[String(k).toLowerCase()] ?? null },
    json: async () => body,
  };
}

function newClient() {
  return new SupabaseClient(BASE, ANON);
}

/** Parse the JSON body the client actually sent. */
function sentBody(fetchMock, callIndex = 0) {
  return JSON.parse(fetchMock.mock.calls[callIndex][1].body);
}

function sentUrl(fetchMock, callIndex = 0) {
  return fetchMock.mock.calls[callIndex][0];
}

let fetchMock;

beforeEach(() => {
  fetchMock = vi.fn();
  globalThis.fetch = fetchMock;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ── Email helpers ──────────────────────────────────────────────────────────
describe("W102 — email normalisation and validation", () => {
  it("trims and lowercases for comparison", () => {
    expect(SupabaseClient.normaliseEmail("  Andy@Example.COM ")).toBe("andy@example.com");
  });

  it("returns empty string for non-strings (never throws)", () => {
    for (const bad of [null, undefined, 42, {}, [], true]) {
      expect(SupabaseClient.normaliseEmail(bad)).toBe("");
    }
  });

  it("accepts ordinary addresses", () => {
    for (const good of ["a@b.co", "andy.tse@yoyai.io", "x+tag@sub.domain.com.au"]) {
      expect(SupabaseClient.isValidEmail(good)).toBe(true);
    }
  });

  it("rejects structurally broken addresses", () => {
    for (const bad of [
      "",
      "   ",
      "not-an-email",
      "@example.com",
      "andy@",
      "andy@localhost",
      "andy@.com",
      "andy@example.",
      "andy tse@example.com",
      "a".repeat(65) + "@example.com",
      "andy@" + "a".repeat(250) + ".com",
    ]) {
      expect(SupabaseClient.isValidEmail(bad)).toBe(false);
    }
  });

  it("masks an address for logs and never echoes the local part", () => {
    const masked = SupabaseClient._maskEmail("andy.tse@yoyai.io");
    expect(masked).toBe("a***@yoyai.io");
    expect(masked).not.toContain("andy.tse");
  });

  it("masks junk input as (invalid) instead of throwing", () => {
    expect(SupabaseClient._maskEmail(null)).toBe("(invalid)");
    expect(SupabaseClient._maskEmail("nope")).toBe("(invalid)");
  });
});

// ── sendMagicLink ──────────────────────────────────────────────────────────
describe("W102 — sendMagicLink", () => {
  it("posts to the GoTrue otp endpoint with the normalised address", async () => {
    fetchMock.mockResolvedValue(mockRes());
    const out = await newClient().sendMagicLink(EMAIL);

    expect(out.ok).toBe(true);
    expect(out.email).toBe("andy@example.com");
    expect(sentUrl(fetchMock)).toBe(`${BASE}/auth/v1/otp`);
    expect(fetchMock.mock.calls[0][1].method).toBe("POST");
    expect(fetchMock.mock.calls[0][1].headers.apikey).toBe(ANON);
    expect(sentBody(fetchMock).email).toBe("andy@example.com");
  });

  it("enables lazy registration by default (offer, not a wall)", async () => {
    fetchMock.mockResolvedValue(mockRes());
    await newClient().sendMagicLink(EMAIL);
    expect(sentBody(fetchMock).create_user).toBe(true);
  });

  it("honours createUser:false for a returning-user flow", async () => {
    fetchMock.mockResolvedValue(mockRes());
    await newClient().sendMagicLink(EMAIL, { createUser: false });
    expect(sentBody(fetchMock).create_user).toBe(false);
  });

  it("never sends a password (no password may be stored for this path)", async () => {
    fetchMock.mockResolvedValue(mockRes());
    await newClient().sendMagicLink(EMAIL);
    const body = sentBody(fetchMock);
    expect(body).not.toHaveProperty("password");
    expect(JSON.stringify(body).toLowerCase()).not.toContain("password");
  });

  it("never sends machineId — the trial is machine-bound, not account-bound", async () => {
    fetchMock.mockResolvedValue(mockRes());
    await newClient().sendMagicLink(EMAIL, {
      // A hostile caller tries to smuggle the machine id into metadata.
      machineId: "machine-abc-123",
      data: { machineId: "machine-abc-123" },
    });
    expect(JSON.stringify(sentBody(fetchMock))).not.toContain("machine-abc-123");
    expect(JSON.stringify(sentBody(fetchMock)).toLowerCase()).not.toContain("machineid");
  });

  it("carries optional display name and source as metadata", async () => {
    fetchMock.mockResolvedValue(mockRes());
    await newClient().sendMagicLink(EMAIL, { displayName: "Andy", source: "deep-task-limit" });
    const body = sentBody(fetchMock);
    expect(body.data.display_name).toBe("Andy");
    expect(body.data.signup_source).toBe("deep-task-limit");
  });

  it("defaults signup_source to desktop", async () => {
    fetchMock.mockResolvedValue(mockRes());
    await newClient().sendMagicLink(EMAIL);
    expect(sentBody(fetchMock).data.signup_source).toBe("desktop");
  });

  it("passes redirect_to only when a deep link is supplied", async () => {
    fetchMock.mockResolvedValue(mockRes());
    await newClient().sendMagicLink(EMAIL);
    expect(sentBody(fetchMock)).not.toHaveProperty("redirect_to");

    fetchMock.mockClear();
    fetchMock.mockResolvedValue(mockRes());
    await newClient().sendMagicLink(EMAIL, { redirectTo: "yoy://auth/callback" });
    expect(sentBody(fetchMock).redirect_to).toBe("yoy://auth/callback");
  });

  it("rejects a bad address locally with human copy, without a round-trip", async () => {
    const out = await newClient().sendMagicLink("not-an-email");
    expect(out.ok).toBe(false);
    expect(out.error).toBe("invalid_email");
    expect(out.message).toMatch(/email/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns network instead of throwing when the connection is down", async () => {
    // _safeFetch turns a thrown fetch into null (offline / DNS / timeout).
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    const out = await newClient().sendMagicLink(EMAIL);
    expect(out.ok).toBe(false);
    expect(out.error).toBe("network");
    expect(out.retryable).toBe(true);
    expect(typeof out.message).toBe("string");
    expect(out.message.length).toBeGreaterThan(0);
  });

  it("surfaces 429 as rate_limited with the server's Retry-After", async () => {
    fetchMock.mockResolvedValue(mockRes({ ok: false, status: 429, headers: { "retry-after": "5" } }));
    const out = await newClient().sendMagicLink(EMAIL);
    expect(out.ok).toBe(false);
    expect(out.error).toBe("rate_limited");
    expect(out.retryAfterMs).toBe(5000);
    expect(out.retryable).toBe(true);
  });

  it("falls back to a 60s retry window when Retry-After is missing or junk", async () => {
    for (const headers of [{}, { "retry-after": "soon" }, { "retry-after": "-3" }]) {
      fetchMock.mockResolvedValue(mockRes({ ok: false, status: 429, headers }));
      const out = await newClient().sendMagicLink(EMAIL);
      expect(out.retryAfterMs).toBe(60000);
    }
  });

  it("reports a 5xx as a transient service problem", async () => {
    fetchMock.mockResolvedValue(mockRes({ ok: false, status: 503, body: {} }));
    const out = await newClient().sendMagicLink(EMAIL);
    expect(out.ok).toBe(false);
    expect(out.error).toBe("send_failed");
    expect(out.message).toMatch(/moment|shortly|try again/i);
  });

  it("never leaks the full address into console.error", async () => {
    fetchMock.mockResolvedValue(mockRes({ ok: false, status: 400, body: { msg: "nope" } }));
    await newClient().sendMagicLink(EMAIL);
    const logged = vi.mocked(console.error).mock.calls.flat().join(" ");
    expect(logged).not.toContain("andy@example.com");
    expect(logged).toContain("a***@example.com");
  });

  it("survives a body that is not JSON", async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 400,
      headers: { get: () => null },
      json: async () => {
        throw new Error("not json");
      },
    });
    const out = await newClient().sendMagicLink(EMAIL);
    expect(out.ok).toBe(false);
    expect(typeof out.message).toBe("string");
  });
});

// ── verifyOtp ──────────────────────────────────────────────────────────────
describe("W102 — verifyOtp", () => {
  const session = {
    access_token: "at-123",
    refresh_token: "rt-456",
    user: { id: "u-1", email: "andy@example.com" },
  };

  it("exchanges a link token for a session and adopts it", async () => {
    fetchMock.mockResolvedValue(mockRes({ body: session }));
    const client = newClient();
    const out = await client.verifyOtp(EMAIL, "  tok-abc  ");

    expect(out.ok).toBe(true);
    expect(out.user.id).toBe("u-1");
    expect(client.accessToken).toBe("at-123");
    expect(client.refreshToken).toBe("rt-456");
    expect(client.user.email).toBe("andy@example.com");
    expect(sentUrl(fetchMock)).toBe(`${BASE}/auth/v1/verify`);
    expect(sentBody(fetchMock)).toEqual({
      type: "magiclink",
      email: "andy@example.com",
      token: "tok-abc",
    });
  });

  it("uses type=email for a typed 6-digit code", async () => {
    fetchMock.mockResolvedValue(mockRes({ body: session }));
    await newClient().verifyOtp(EMAIL, "123456", { type: "email" });
    expect(sentBody(fetchMock).type).toBe("email");
  });

  it("defaults unknown types to magiclink (never forwards caller junk)", async () => {
    fetchMock.mockResolvedValue(mockRes({ body: session }));
    await newClient().verifyOtp(EMAIL, "tok", { type: "admin; drop table" });
    expect(sentBody(fetchMock).type).toBe("magiclink");
  });

  it("rejects an empty token locally with human copy, without a round-trip", async () => {
    for (const empty of ["", "   ", null, undefined, 42]) {
      const out = await newClient().verifyOtp(EMAIL, empty);
      expect(out.ok).toBe(false);
      expect(out.error).toBe("invalid_token");
      expect(out.message).toMatch(/link|code/i);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects an absurdly long token rather than posting it", async () => {
    const out = await newClient().verifyOtp(EMAIL, "x".repeat(513));
    expect(out.ok).toBe(false);
    expect(out.error).toBe("invalid_token");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses to adopt a 200 response that carries no access_token", async () => {
    const client = newClient();
    fetchMock.mockResolvedValue(mockRes({ ok: true, status: 200, body: { user: { id: "u-1" } } }));
    const out = await client.verifyOtp(EMAIL, "tok");

    expect(out.ok).toBe(false);
    expect(out.error).toBe("verify_failed");
    // A phantom session would show the UI as signed-in while requests ran as anon.
    expect(client.accessToken).toBeNull();
    expect(client.user).toBeNull();
  });

  it("leaves an existing session untouched when verification fails", async () => {
    const client = newClient();
    client.accessToken = "existing";
    client.user = { id: "old" };
    fetchMock.mockResolvedValue(mockRes({ ok: false, status: 403, body: { msg: "Token has expired" } }));
    const out = await client.verifyOtp(EMAIL, "tok");

    expect(out.ok).toBe(false);
    expect(client.accessToken).toBe("existing");
    expect(client.user.id).toBe("old");
  });

  it("explains an expired link in plain language", async () => {
    fetchMock.mockResolvedValue(
      mockRes({ ok: false, status: 403, body: { error_description: "Email link is expired" } }),
    );
    const out = await newClient().verifyOtp(EMAIL, "tok");
    expect(out.ok).toBe(false);
    expect(out.message).toMatch(/expired/i);
  });

  it("treats 'invalid token' as request-a-fresh-one, not a scary error", async () => {
    fetchMock.mockResolvedValue(mockRes({ ok: false, status: 401, body: { msg: "Invalid token" } }));
    const out = await newClient().verifyOtp(EMAIL, "tok");
    expect(out.message).toMatch(/fresh one|valid/i);
  });

  it("returns rate_limited with a retry window on 429", async () => {
    fetchMock.mockResolvedValue(mockRes({ ok: false, status: 429, headers: { "retry-after": "30" } }));
    const out = await newClient().verifyOtp(EMAIL, "tok");
    expect(out.error).toBe("rate_limited");
    expect(out.retryAfterMs).toBe(30000);
  });

  it("returns network instead of throwing when offline", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    const out = await newClient().verifyOtp(EMAIL, "tok");
    expect(out.error).toBe("network");
    expect(out.retryable).toBe(true);
  });

  it("never throws for any hostile input combination", async () => {
    fetchMock.mockResolvedValue(mockRes({ body: {} }));
    const client = newClient();
    for (const [e, t] of [
      [null, null],
      [EMAIL, {}],
      [{}, []],
      ["a@b.co", Symbol.iterator],
    ]) {
      await expect(client.verifyOtp(e, t)).resolves.toBeTypeOf("object");
    }
  });
});

// ── Integration + boundaries ───────────────────────────────────────────────
describe("W102 — funnel integration and boundaries", () => {
  it("a verified email feeds SignupFunnel.markVerified without throwing", async () => {
    fetchMock.mockResolvedValue(mockRes({ body: { access_token: "at", refresh_token: "rt", user: { id: "u-1" } } }));
    const client = newClient();
    const verified = await client.verifyOtp(EMAIL, "tok");
    expect(verified.ok).toBe(true);

    const funnel = new SignupFunnel();
    expect(() => funnel.markVerified({ email: verified.user?.email })).not.toThrow();
  });

  it("grants no entitlement: this module contains no pricing or quota rule", () => {
    const src = require("fs").readFileSync(require("path").join(__dirname, "../../account/supabase-client.js"), "utf8");
    for (const forbidden of ["addBonusDays", "startTrial", "buildWallNotice", "29", "290"]) {
      // "29"/"290" are checked as standalone money literals, not as substrings
      // of unrelated identifiers (e.g. a 290ms timeout), so we match $ amounts.
      const pattern =
        forbidden === "29" || forbidden === "290" ? new RegExp(`\\$${forbidden}\\b`) : new RegExp(forbidden);
      expect(pattern.test(src)).toBe(false);
    }
  });

  it("exposes both methods as functions on the client", () => {
    const client = newClient();
    expect(typeof client.sendMagicLink).toBe("function");
    expect(typeof client.verifyOtp).toBe("function");
  });
});
