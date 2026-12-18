/**
 * channel-bridge.test.js — W4 acceptance test.
 *
 * Proves, against a MOCKED Telegram surface:
 *   - authorized ID drives the attached browser
 *   - unauthorized ID is rejected
 *   - a HUNG action still produces a reply within the timeout
 */
import { describe, it, expect } from "vitest";
import {
  parseAllowlist,
  isAuthorized,
  withTimeout,
  handleMessage,
} from "../../tools/channel-bridge.js";

const ALLOW = "111111,222222";

describe("channel-bridge — authorization (fail-closed)", () => {
  it("parses allowlist from a comma string", () => {
    expect(parseAllowlist("111,222 , 333")).toEqual(["111", "222", "333"]);
    expect(parseAllowlist("")).toEqual([]);
    expect(parseAllowlist(undefined)).toEqual([]);
  });

  it("authorizes only allow-listed chat IDs", () => {
    expect(isAuthorized("111111", ALLOW)).toBe(true);
    expect(isAuthorized(111111, ALLOW)).toBe(true);
    expect(isAuthorized("999999", ALLOW)).toBe(false);
  });

  it("denies EVERYONE when the allowlist is empty", () => {
    expect(isAuthorized("111111", "")).toBe(false);
    expect(isAuthorized("111111", [])).toBe(false);
  });
});

describe("channel-bridge — authorized drives browser", () => {
  it("returns the attached browser tabs to an authorized chat", async () => {
    const res = await handleMessage(
      { chatId: "111111", text: "/tabs 9222" },
      {
        allowlist: ALLOW,
        actions: {
          tabs: async (port) => ({ ok: true, browser: "Chrome/155", titles: ["Gmail — Inbox"], port }),
        },
      },
    );
    expect(res.ok).toBe(true);
    expect(res.reply).toContain("Chrome/155");
    expect(res.reply).toContain("Gmail — Inbox");
  });
});

describe("channel-bridge — unauthorized rejected", () => {
  it("rejects an unauthorized chat ID with a reply (no silent drop)", async () => {
    const res = await handleMessage(
      { chatId: "999999", text: "/tabs 9222" },
      { allowlist: ALLOW, actions: { tabs: async () => ({ ok: true, titles: [] }) } },
    );
    expect(res.ok).toBe(false);
    expect(res.code).toBe("UNAUTHORIZED");
    expect(res.reply).toBeTruthy();
  });
});

describe("channel-bridge — hung action still replies", () => {
  it("replies within the timeout when the action hangs forever", async () => {
    const never = new Promise(() => {}); // never resolves
    const start = Date.now();
    const res = await handleMessage(
      { chatId: "111111", text: "/tabs 9222" },
      {
        allowlist: ALLOW,
        timeoutMs: 150,
        actions: { tabs: () => never },
      },
    );
    const elapsed = Date.now() - start;
    expect(res.ok).toBe(false);
    expect(res.code).toBe("TIMEOUT");
    expect(res.reply).toContain("did not respond");
    expect(elapsed).toBeLessThan(1000); // well under any real timeout
  });

  it("withTimeout resolves (never rejects) on a throwing action", async () => {
    const res = await withTimeout(Promise.reject(new Error("boom")), 500, () => ({ ok: false }));
    expect(res.ok).toBe(false);
    expect(res.error).toBe("boom");
  });
});

describe("channel-bridge — no silent stop on any path", () => {
  it("unknown command still returns a reply", async () => {
    const res = await handleMessage({ chatId: "111111", text: "/wat" }, { allowlist: ALLOW });
    expect(res.reply).toBeTruthy();
    expect(res.code).toBe("UNKNOWN_COMMAND");
  });

  it("attach failure returns an actionable next step", async () => {
    const res = await handleMessage(
      { chatId: "111111", text: "/tabs 9222" },
      { allowlist: ALLOW, actions: { tabs: async () => ({ ok: false, code: "CDP_UNAVAILABLE", nextStep: "Launch Chrome with the debug port." }) } },
    );
    expect(res.ok).toBe(false);
    expect(res.reply).toContain("Launch Chrome with the debug port");
  });
});
