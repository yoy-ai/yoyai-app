"use strict";
/**
 * telegram-email-card — numbered-choice reply (plain-text card fallback).
 *
 * WHY [Boss directive 2026-12-24]: when a channel cannot render inline buttons,
 * card-fallback delivers the card as plain text ("1. Reply / 2. Not needed / 3. Edit")
 * and remembers the buttons. A typed number MUST resolve back to the button's
 * callback_data — otherwise the text fallback is a dead end (the user types "2"
 * and nothing happens).
 */

const cf = require("../../communication/card-fallback");
const { _handleEmailCardNumberReply } = require("../../chatroom/telegram-email-card");

const KEY = "enquiry-watch";
const msg = { message_id: 42, chat: { id: 7 } };

function makeCtx() {
  const seen = [];
  return {
    seen,
    ctx: {
      _handleEmailCardCallback: async (cbq) => {
        seen.push(cbq);
        return { ok: true };
      },
    },
  };
}

describe("telegram-email-card — numbered choice reply", () => {
  beforeEach(() => cf.clearChoices(KEY));

  test("maps a typed number back to the button and reuses the card callback", async () => {
    cf.rememberChoices(KEY, [
      { text: "Reply", callback_data: "yoye:r:1" },
      { text: "Not needed", callback_data: "yoye:skip:1" },
    ]);
    const { ctx, seen } = makeCtx();
    const handled = await _handleEmailCardNumberReply.call(ctx, msg, "2");
    expect(handled).toBe(true);
    expect(seen.length).toBe(1);
    expect(seen[0].data).toBe("yoye:skip:1");
  });

  test("accepts '2.' and full-width '\uff12'", async () => {
    cf.rememberChoices(KEY, [
      { text: "A", callback_data: "yoye:a:1" },
      { text: "B", callback_data: "yoye:b:1" },
    ]);
    const { ctx, seen } = makeCtx();
    expect(await _handleEmailCardNumberReply.call(ctx, msg, "\uff12")).toBe(true);
    expect(seen[0].data).toBe("yoye:b:1");
    cf.rememberChoices(KEY, [
      { text: "A", callback_data: "yoye:a:1" },
      { text: "B", callback_data: "yoye:b:1" },
    ]);
    expect(await _handleEmailCardNumberReply.call(ctx, msg, "1.")).toBe(true);
    expect(seen[1].data).toBe("yoye:a:1");
  });

  test("clears the choices after use so the same number cannot be replayed", async () => {
    cf.rememberChoices(KEY, [{ text: "Reply", callback_data: "yoye:r:1" }]);
    const { ctx } = makeCtx();
    expect(await _handleEmailCardNumberReply.call(ctx, msg, "1")).toBe(true);
    expect(cf.resolveChoice(KEY, "1")).toBe(null);
  });

  test("ignores ordinary text so the normal chat turn still runs", async () => {
    cf.rememberChoices(KEY, [{ text: "Reply", callback_data: "yoye:r:1" }]);
    const { ctx, seen } = makeCtx();
    expect(await _handleEmailCardNumberReply.call(ctx, msg, "please send me the quote")).toBe(false);
    expect(seen.length).toBe(0);
  });

  test("returns false when nothing was remembered or the number is out of range", async () => {
    const { ctx, seen } = makeCtx();
    expect(await _handleEmailCardNumberReply.call(ctx, msg, "2")).toBe(false);
    cf.rememberChoices(KEY, [{ text: "only", callback_data: "yoye:r:1" }]);
    expect(await _handleEmailCardNumberReply.call(ctx, msg, "9")).toBe(false);
    expect(seen.length).toBe(0);
  });

  test("is attached to TelegramHandler by applyTelegramEmailCard", () => {
    const { applyTelegramEmailCard } = require("../../chatroom/telegram-email-card");
    function H() {}
    applyTelegramEmailCard(H);
    expect(typeof H.prototype._handleEmailCardNumberReply).toBe("function");
  });
});
