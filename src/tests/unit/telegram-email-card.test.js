"use strict";
/**
 * telegram-email-card — the Telegram side of the email reply-card round trip.
 *
 * WHY [Boss directive 2026-12-23]: after tapping a card button the SAME three
 * buttons stayed on the message, nothing visibly happened, and a failed send
 * looked exactly like a successful one. These tests pin the contract:
 *   • the tap is answered, so the spinner always stops
 *   • the SAME message is edited into the card's new state (text + keyboard)
 *   • a failure always produces a visible toast that says nothing was sent
 *   • when nothing can be re-rendered, the message is left alone
 *   • the mixin is attached to TelegramHandler, so the Reply button has a handler
 */

const path = require("path");
const { _emailCardToast, applyTelegramEmailCard } = require("../../chatroom/telegram-email-card");

/** A TelegramHandler stand-in that records every _tgApi call. */
function makeHandler() {
  const calls = [];
  function H() {
    this.calls = calls;
    this.chatId = 99;
  }
  H.prototype._tgApi = async function (method, payload) {
    calls.push({ method, payload });
    return { ok: true };
  };
  applyTelegramEmailCard(H); // the same attach path production uses
  return new H();
}

const cbq = (data, msgId = 777, chatId = 99) => ({
  id: "cbq-1",
  data,
  message: { message_id: msgId, chat: { id: chatId } },
});

describe("telegram-email-card — toast wording", () => {
  test("success uses the card's own description; noop says nothing", () => {
    expect(_emailCardToast({ ok: true, action: "send", toast: "Sent." })).toBe("Sent.");
    expect(_emailCardToast({ ok: true, action: "noop" })).toBe("");
    expect(_emailCardToast({ ok: true, action: "reply" })).toBe("Done.");
  });

  test("every failure is visible and never claims success", () => {
    const reasons = [
      "already-resolved",
      "not-found",
      "no-draft-engine",
      "no-gateway",
      "draft-failed",
      "queue-failed",
      "send-failed",
      "already-sent",
      "no-draft",
      "error",
      "something-new",
    ];
    for (const r of reasons) {
      const t = _emailCardToast({ ok: false, reason: r });
      expect(t.length).toBeGreaterThan(0);
      // must never carry the success marker, nor read as a plain "Sent."
      expect(t).not.toMatch(/\u2705/);
      expect(t).not.toMatch(/^\s*sent\.\s*$/i);
    }
    expect(_emailCardToast(null).length).toBeGreaterThan(0);
  });

  test("a failed send says that nothing left YOY and that it can be retried", () => {
    const t = _emailCardToast({ ok: false, reason: "send-failed" });
    expect(t).toContain("nothing left YOY");
    expect(t).toContain("retry");
  });
});

describe("telegram-email-card — _handleEmailCardCallback", () => {
  test("the tap is answered and the SAME message is edited into the new card", async () => {
    const rc = require("../../email/reply-card");
    const spy = [];
    rc.setDeps({
      draftEngine: { draftReply: async () => ({ success: false, error: "x" }) },
      gateway: {},
    });
    const real = rc.handleCallbackQuery;
    rc.handleCallbackQuery = async () => {
      spy.push(1);
      return { ok: true, action: "send", card: { text: "NEW TEXT", reply_markup: { inline_keyboard: [] } } };
    };

    const h = makeHandler();
    const res = await h._handleEmailCardCallback(cbq("yoye:y:abc"));

    rc.handleCallbackQuery = real;
    rc.setDeps(null);

    expect(spy.length).toBe(1);
    expect(res.ok).toBe(true);
    const methods = h.calls.map((c) => c.method);
    expect(methods).toEqual(["answerCallbackQuery", "editMessageText"]);
    expect(h.calls[0].payload.callback_query_id).toBe("cbq-1");
    expect(h.calls[1].payload).toMatchObject({ chat_id: 99, message_id: 777, text: "NEW TEXT" });
  });

  test("a failed send still answers the tap, with a toast that says nothing was sent", async () => {
    const rc = require("../../email/reply-card");
    const real = rc.handleCallbackQuery;
    rc.handleCallbackQuery = async () => ({ ok: false, reason: "send-failed" });

    const h = makeHandler();
    const res = await h._handleEmailCardCallback(cbq("yoye:y:abc"));

    rc.handleCallbackQuery = real;

    expect(res.ok).toBe(false);
    expect(h.calls.length).toBe(1); // answered, nothing to re-render
    expect(h.calls[0].method).toBe("answerCallbackQuery");
    expect(h.calls[0].payload.text).toContain("nothing left YOY");
  });

  test("nothing is re-rendered when the card module returns no card", async () => {
    const rc = require("../../email/reply-card");
    const real = rc.handleCallbackQuery;
    rc.handleCallbackQuery = async () => ({ ok: false, reason: "already-resolved" });

    const h = makeHandler();
    await h._handleEmailCardCallback(cbq("yoye:r:abc"));

    rc.handleCallbackQuery = real;

    expect(h.calls.map((c) => c.method)).toEqual(["answerCallbackQuery"]);
    expect(h.calls[0].payload.text).toBe("Already handled.");
  });

  test("a throwing card module never breaks the poll loop: answered, not re-rendered, no throw", async () => {
    const rc = require("../../email/reply-card");
    const real = rc.handleCallbackQuery;
    rc.handleCallbackQuery = async () => {
      throw new Error("disk on fire");
    };

    const h = makeHandler();
    let res;
    res = await h._handleEmailCardCallback(cbq("yoye:r:abc")); // must resolve, never reject — a throw fails this test

    rc.handleCallbackQuery = real;

    expect(res.ok).toBe(false);
    expect(res.reason).toBe("error");
    expect(h.calls.map((c) => c.method)).toEqual(["answerCallbackQuery"]);
  });

  test("a Telegram API that throws is swallowed — the handler still returns the result", async () => {
    const rc = require("../../email/reply-card");
    const real = rc.handleCallbackQuery;
    rc.handleCallbackQuery = async () => ({ ok: true, action: "skip", card: { text: "x", reply_markup: {} } });

    function H() {
      this.chatId = 99;
    }
    H.prototype._tgApi = async function () {
      throw new Error("network down");
    };
    applyTelegramEmailCard(H);
    const h = new H();
    let res;
    res = await h._handleEmailCardCallback(cbq("yoye:s:abc")); // must resolve, never reject — a throw fails this test

    rc.handleCallbackQuery = real;

    expect(res.ok).toBe(true);
  });
});

describe("telegram-email-card — wiring", () => {
  test("applyTelegramEmailCard puts the handler on the prototype", () => {
    function Fake() {}
    expect(Fake.prototype._handleEmailCardCallback).toBeUndefined();
    applyTelegramEmailCard(Fake);
    expect(typeof Fake.prototype._handleEmailCardCallback).toBe("function");
  });

  test("the real TelegramHandler has exactly one handler, and it is the mixin's", () => {
    const fs = require("fs");
    const { TelegramHandler } = require("../../chatroom/telegram");
    const mixin = require("../../chatroom/telegram-email-card");
    expect(TelegramHandler.prototype._handleEmailCardCallback).toBe(mixin._handleEmailCardCallback);

    const head = fs.readFileSync(path.join(__dirname, "../../chatroom/telegram.js"), "utf8");
    expect(head).toContain('require("./telegram-email-card").applyTelegramEmailCard(TelegramHandler)');
    // the old dead-end handler must not come back next to the new one
    expect((head.match(/async _handleEmailCardCallback\(/g) || []).length).toBe(0);
    expect(head).toContain("await this._handleEmailCardCallback(update.callback_query);");
  });
});
