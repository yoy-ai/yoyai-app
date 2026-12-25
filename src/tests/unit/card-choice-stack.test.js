"use strict";
/**
 * card-choice-stack.test.js
 * [Boss directive 2026-12-24, second pass]
 *
 * Two defects in the numbered-reply path:
 *   1. the choice map held ONE entry per chatKey, so a briefing that delivered
 *      several cards let each new card overwrite the previous one — typing "1"
 *      resolved against the LAST card only;
 *   2. only the Telegram sendWithKeyboard path mirrored a card into the main
 *      chatroom, so a card that fell back to plain text (desktop adapter)
 *      never showed up there as a card.
 *
 * These tests pin the stack behaviour and the single mirror choke point.
 */

const path = require("path");
const cf = require(path.join(__dirname, "../../communication/card-fallback.js"));

function card(label, prefix) {
  return {
    text: "📧 " + label,
    reply_markup: {
      inline_keyboard: [
        [{ text: "✍️ 回覆", callback_data: "yoye:" + prefix + ":reply" }],
        [{ text: "🚫 唔需要", callback_data: "yoye:" + prefix + ":skip" }],
      ],
    },
  };
}

const CARD_A = card("A", "1");
const CARD_B = card("B", "2");

describe("card-fallback — numbered choice stack", () => {
  beforeEach(() => cf.clearChoices("chat-9"));
  afterEach(() => {
    cf.clearChoices("chat-9");
    delete global.chatroomRelay;
  });

  it("the newest card wins when several cards were delivered", () => {
    cf.rememberChoices("chat-9", cf.flattenButtons(CARD_A));
    cf.rememberChoices("chat-9", cf.flattenButtons(CARD_B));
    expect(cf.resolveChoice("chat-9", "1").callback_data).toBe("yoye:2:reply");
  });

  it("consumeChoice pops the newest set, exposing the one before it", () => {
    cf.rememberChoices("chat-9", cf.flattenButtons(CARD_A));
    cf.rememberChoices("chat-9", cf.flattenButtons(CARD_B));

    expect(cf.consumeChoice("chat-9", "1").callback_data).toBe("yoye:2:reply");
    expect(cf.consumeChoice("chat-9", "2").callback_data).toBe("yoye:1:skip");
    expect(cf.consumeChoice("chat-9", "1")).toBeNull();
  });

  it("resolveChoice does not consume — the same answer still resolves twice", () => {
    cf.rememberChoices("chat-9", cf.flattenButtons(CARD_A));
    expect(cf.resolveChoice("chat-9", "1").callback_data).toBe("yoye:1:reply");
    expect(cf.resolveChoice("chat-9", "1").callback_data).toBe("yoye:1:reply");
  });

  it("consumeChoice returns null for a number the newest card does not have", () => {
    cf.rememberChoices("chat-9", cf.flattenButtons(CARD_A));
    expect(cf.consumeChoice("chat-9", "9")).toBeNull();
    expect(cf.resolveChoice("chat-9", "1").callback_data).toBe("yoye:1:reply");
  });

  it("deliverCard mirrors the card into the main chatroom on the text fallback path", async () => {
    const relay = {
      history: [
        { role: "user", text: "brief me" },
        { role: "assistant", text: "here is your briefing" },
      ],
    };
    global.chatroomRelay = relay;

    const sender = {
      async send() {
        return { ok: true };
      },
    };
    const res = await cf.deliverCard(sender, CARD_A, { chatKey: "chat-9" });
    expect(res.ok).toBe(true);
    expect(res.mode).toBe("text");

    const last = relay.history[relay.history.length - 1];
    expect(Array.isArray(last.richCards)).toBe(true);
    expect(last.richCards.some((c) => c.kind === "interactive" && c.text === CARD_A.text)).toBe(true);
  });

  it("deliverCard mirrors the card on the native card path too", async () => {
    const relay = {
      history: [{ role: "assistant", text: "sent" }],
    };
    global.chatroomRelay = relay;
    const sender = {
      channel: "telegram",
      async sendWithKeyboard() {
        return { ok: true };
      },
    };
    const res = await cf.deliverCard(sender, CARD_B);
    expect(res.ok).toBe(true);
    expect(res.mode).toBe("card");
    const last = relay.history[relay.history.length - 1];
    expect(last.richCards.some((c) => c.kind === "interactive" && c.text === CARD_B.text)).toBe(true);
  });

  it("a mirror failure never breaks delivery", async () => {
    global.chatroomRelay = {
      get history() {
        throw new Error("history exploded");
      },
    };
    const sender = {
      async send() {
        return { ok: true };
      },
    };
    const res = await cf.deliverCard(sender, CARD_A, { chatKey: "chat-9" });
    expect(res.ok).toBe(true);
    expect(res.mode).toBe("text");
  });
});
