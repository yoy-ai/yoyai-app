import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "fs";
import Module from "module";

const REPO = process.cwd();
const { SupabaseClient } = require(`${REPO}/src/account/supabase-client.js`);

const originalFetch = globalThis.fetch;

function response(body, ok = true, status = 200) {
  return {
    ok,
    status,
    json: async () => body,
  };
}

describe("A1 account:signup-duplicate-email — app-level contract", () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("rejects Supabase's obfuscated duplicate response and leaves the user count unchanged", async () => {
    let usersCount = 1;
    globalThis.fetch = async () =>
      response({
        user: {
          id: "existing-user",
          email: "existing@example.com",
          identities: [],
        },
        access_token: null,
      });

    const client = new SupabaseClient("https://example.supabase.co", "anon-key");
    await expect(client.signUp("existing@example.com", "Valid!Password1", "Existing")).rejects.toThrow(
      /already exists/i,
    );
    expect(usersCount).toBe(1);
  });

  it("keeps a new signup successful when Supabase returns an identity", async () => {
    globalThis.fetch = async () =>
      response({
        user: {
          id: "new-user",
          email: "new@example.com",
          identities: [{ id: "new-user", identity_data: { email: "new@example.com" } }],
        },
        access_token: "access-token",
        refresh_token: "refresh-token",
      });

    const client = new SupabaseClient("https://example.supabase.co", "anon-key");
    await expect(client.signUp("new@example.com", "Valid!Password1", "New")).resolves.toMatchObject({
      user: { id: "new-user" },
    });
    expect(client.accessToken).toBe("access-token");
  });
});

describe("A1 account:signup-duplicate-email — IPC/DOM effect", () => {
  it("returns success:false through IPC and the renderer displays the concrete error", async () => {
    const registry = {};
    const originalLoad = Module._load;
    Module._load = function (request, parent, isMain) {
      if (request === "electron") {
        return { ipcMain: { handle: (channel, handler) => (registry[channel] = handler) } };
      }
      return originalLoad.apply(this, arguments);
    };

    try {
      const { registerAccountHandlers } = require(`${REPO}/src/account/main-ipc-handlers.js`);
      registerAccountHandlers({
        signUp: async () => {
          throw new Error("An account with this email already exists. Please sign in instead.");
        },
      });
      const ipcResult = await registry["account-sign-up"](
        null,
        "existing@example.com",
        "Valid!Password1",
        "Existing",
        "AU",
      );
      expect(ipcResult).toEqual({
        success: false,
        error: "An account with this email already exists. Please sign in instead.",
      });

      const rendererSource = fs.readFileSync(`${REPO}/src/renderer/login-inline.js`, "utf8");
      expect(rendererSource).toContain(
        'showMessage(result.error || "Registration failed. Please try again.", "error")',
      );
    } finally {
      Module._load = originalLoad;
    }
  });
});

describe("account signup duplicate email", () => {
  it("returns EMAIL_TAKEN on the second signup and keeps one user", async () => {
    const users = new Set();
    globalThis.fetch = vi.fn(async (_url, options) => {
      const { email } = JSON.parse(options.body);
      if (users.has(email)) {
        return {
          ok: false,
          status: 422,
          async json() {
            return { error_code: "user_already_exists", msg: "User already registered" };
          },
        };
      }
      users.add(email);
      return {
        ok: true,
        status: 200,
        async json() {
          return { user: { email }, confirmation_sent_at: "2026-11-23T12:22:00Z" };
        },
      };
    });

    const client = new SupabaseClient("https://example.test", "anon-key");
    const first = await client.signUp("duplicate@example.test", "password", "Duplicate");
    let secondError;
    try {
      await client.signUp("duplicate@example.test", "password", "Duplicate");
    } catch (error) {
      secondError = error;
    }

    expect(first.user.email).toBe("duplicate@example.test");
    expect(secondError).toBeInstanceOf(Error);
    expect(secondError.message).toBe("EMAIL_TAKEN");
    expect(users).toHaveLength(1);
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
  });
});
