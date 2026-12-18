/**
 * A1 account:password-reset — IPC contract measurement.
 * Proves the renderer bridge reaches AccountManager.resetPassword(email),
 * preserves a successful provider result, and returns the standard failure
 * envelope when the provider rejects.
 */
import { describe, it, expect, beforeEach, afterAll } from "vitest";

const Module = require("module");
const registry = {};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "electron") {
    return {
      ipcMain: {
        handle: (channel, fn) => {
          registry[channel] = fn;
        },
      },
    };
  }
  return originalLoad.apply(this, arguments);
};

const { registerAccountHandlers } = require("../../account/main-ipc-handlers.js");

afterAll(() => {
  Module._load = originalLoad;
});

function makeManager(resetPassword) {
  return { resetPassword };
}

beforeEach(() => {
  delete registry["account-reset-password"];
});

describe("A1 account:password-reset", () => {
  it("passes the requested email to AccountManager and returns success", async () => {
    const calls = [];
    registerAccountHandlers(
      makeManager(async (email) => {
        calls.push(email);
        return true;
      }),
    );

    const result = await registry["account-reset-password"]({}, "boss@example.test");

    expect(calls).toEqual(["boss@example.test"]);
    expect(result).toEqual({ success: true });
  });

  it("returns the standard failure envelope when reset fails", async () => {
    registerAccountHandlers(
      makeManager(async () => {
        throw new Error("provider unavailable");
      }),
    );

    const result = await registry["account-reset-password"]({}, "boss@example.test");

    expect(result).toEqual({ success: false, error: "provider unavailable" });
  });
});
