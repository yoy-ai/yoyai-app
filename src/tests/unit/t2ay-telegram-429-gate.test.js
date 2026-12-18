"use strict";

/**
 * T2-AY — Telegram 429 rate-limit gate.
 *
 * Boss halted Jason at 01:55 on 2026-11-16 for "repeat-loop + Telegram 429 spam". The log shows one
 * send per second while Telegram answered "Too Many Requests: retry after 175" — the sender logged
 * the refusal and returned normally, so every caller kept trying, and each attempt extends the ban.
 *
 * These tests pin the gate: the first 429 parks sends, later attempts never reach the network, and
 * the window never shortens on a stale (shorter) retry_after.
 */

const assert = require("assert");
const path = require("path");

const parts = require(path.join(__dirname, "../../chatroom/telegram-send-parts.js"));

describe("t2ay telegram 429 gate", () => {
  beforeEach(() => {
    parts._resetRateGateForTests();
  });

  afterEach(() => {
    parts._resetRateGateForTests();
  });

  it("reads retry_after from parameters (the documented shape)", () => {
    assert.strictEqual(parts._retryAfterMs({ parameters: { retry_after: 175 } }), 175000);
  });

  it("reads retry_after out of the description when parameters are absent", () => {
    assert.strictEqual(parts._retryAfterMs({ description: "Too Many Requests: retry after 42" }), 42000);
  });

  it("returns 0 for a non-rate-limit failure (must not park sends)", () => {
    assert.strictEqual(parts._retryAfterMs({ description: "Bad Request: chat not found" }), 0);
    assert.strictEqual(parts._retryAfterMs({}), 0);
    assert.strictEqual(parts._retryAfterMs(null), 0);
  });

  it("opening a window parks sends", () => {
    assert.strictEqual(parts._rateLimited(), false);
    parts._enterRateLimit(5000, "sendMessage");
    assert.strictEqual(parts._rateLimited(), true);
  });

  it("a later SHORTER retry_after never re-opens a longer window early", () => {
    parts._enterRateLimit(60000, "sendMessage");
    const first = parts._rateGate.blockedUntil;
    parts._enterRateLimit(1000, "sendMessage"); // Telegram echoing a stale smaller value
    assert.ok(parts._rateGate.blockedUntil >= first, "window must not shrink");
  });

  it("a later LONGER retry_after extends the window", () => {
    parts._enterRateLimit(2000, "sendMessage");
    const first = parts._rateGate.blockedUntil;
    parts._enterRateLimit(30000, "sendMessage");
    assert.ok(parts._rateGate.blockedUntil > first, "window must extend");
  });

  it("a parked send performs no network call at all", async () => {
    const TargetFn = function Target() {};
    parts.applyTelegramSendParts(TargetFn, { _tgFetch: async () => ({ json: async () => ({ ok: true }) }) });
    const inst = new TargetFn();
    inst.botToken = "test";

    let calls = 0;
    inst._fetchRetry = async () => {
      calls += 1;
      return { json: async () => ({ ok: true }) };
    };

    parts._enterRateLimit(5000, "sendMessage");
    calls = 0;
    await inst._sendText("hello");
    assert.strictEqual(calls, 0, "a parked window must not reach the network");
    assert.ok(parts._rateGate.droppedDuringWindow >= 1, "the drop must be counted, not silent");
  });

  it("the API path is parked too — a different method cannot reopen a ban", async () => {
    const TargetFn = function Target() {};
    parts.applyTelegramSendParts(TargetFn, { _tgFetch: async () => ({ json: async () => ({ ok: true }) }) });
    const inst = new TargetFn();
    inst.botToken = "test";
    let calls = 0;
    inst._fetchRetry = async () => {
      calls += 1;
      return { json: async () => ({ ok: true, result: {} }) };
    };

    parts._enterRateLimit(5000, "sendMessage");
    const res = await inst._tgApi("editMessageText", {});
    assert.strictEqual(calls, 0, "no network call while parked");
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.retryLater, true, "the caller must be able to tell this was a rate limit, not a failure");
  });

  it("a 429 response from the API opens the window (the fix actually triggers)", async () => {
    const TargetFn = function Target() {};
    parts.applyTelegramSendParts(TargetFn, { _tgFetch: async () => ({ json: async () => ({ ok: true }) }) });
    const inst = new TargetFn();
    inst.botToken = "test";
    inst._fetchRetry = async () => ({
      json: async () => ({
        ok: false,
        description: "Too Many Requests: retry after 7",
        parameters: { retry_after: 7 },
      }),
    });

    const res = await inst._tgApi("sendMessage", {});
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.retryLater, true);
    assert.strictEqual(parts._rateLimited(), true, "the 429 must park the gate");
  });
});
