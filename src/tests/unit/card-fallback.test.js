"use strict";
const cf = require("../../communication/card-fallback.js");

const CARD = {
  text: "📧 New enquiry\nJohn Smith — Fitout quote",
  reply_markup: {
    inline_keyboard: [
      [{ text: "✍️ 回覆", callback_data: "yoye:reply:1" }],
      [
        { text: "🚫 唔需要回覆", callback_data: "yoye:skip:1" },
        { text: "✏️ 改", callback_data: "yoye:edit:1" },
      ],
    ],
  },
};

describe("card-fallback", () => {
  beforeEach(() => {
    cf.clearChoices("chat-1");
  });

  it("supportsCards is true only when sendWithKeyboard exists", () => {
    expect(cf.supportsCards(null)).toBe(false);
    expect(cf.supportsCards({ send() {} })).toBe(false);
    expect(cf.supportsCards({ sendWithKeyboard() {} })).toBe(true);
  });

  it("flattenButtons reads the inline keyboard in reading order", () => {
    const b = cf.flattenButtons(CARD);
    expect(b.map((x) => x.callback_data)).toEqual(["yoye:reply:1", "yoye:skip:1", "yoye:edit:1"]);
  });

  it("renderCardAsText keeps the card text and numbers the options", () => {
    const t = cf.renderCardAsText(CARD);
    expect(t).toContain("New enquiry");
    expect(t).toContain("1. ✍️ 回覆");
    expect(t).toContain("2. 🚫 唔需要回覆");
    expect(t).toContain("3. ✏️ 改");
    expect(t).toContain("回覆數字揀");
  });

  it("deliverCard uses the native card when the channel supports it", async () => {
    const sent = [];
    const sender = {
      async sendWithKeyboard(text, kb) {
        sent.push({ text, kb });
        return { ok: true };
      },
    };
    const res = await cf.deliverCard(sender, CARD);
    expect(res.ok).toBe(true);
    expect(res.mode).toBe("card");
    expect(sent.length).toBe(1);
  });

  it("deliverCard degrades to numbered text when the channel has no buttons", async () => {
    const texts = [];
    const sender = {
      async send(t) {
        texts.push(t);
        return { ok: true };
      },
    };
    const res = await cf.deliverCard(sender, CARD, { chatKey: "chat-1" });
    expect(res.ok).toBe(true);
    expect(res.mode).toBe("text");
    expect(res.fallback).toBe(true);
    expect(texts.length).toBe(1);
    expect(texts[0]).toContain("1. ✍️ 回覆");
  });

  it("deliverCard falls back to text when sendWithKeyboard throws", async () => {
    const texts = [];
    const sender = {
      async sendWithKeyboard() {
        throw new Error("no markup support");
      },
      async send(t) {
        texts.push(t);
        return { ok: true };
      },
    };
    const res = await cf.deliverCard(sender, CARD);
    expect(res.ok).toBe(true);
    expect(res.mode).toBe("text");
    expect(texts.length).toBe(1);
  });

  it("deliverCard reports failure when there is no delivery path at all", async () => {
    const res = await cf.deliverCard({}, CARD);
    expect(res.ok).toBe(false);
  });

  it("resolveChoice maps a typed number back to the button", () => {
    cf.rememberChoices("chat-1", cf.flattenButtons(CARD));
    expect(cf.resolveChoice("chat-1", "1").callback_data).toBe("yoye:reply:1");
    expect(cf.resolveChoice("chat-1", "2.").callback_data).toBe("yoye:skip:1");
    expect(cf.resolveChoice("chat-1", "3").callback_data).toBe("yoye:edit:1");
    expect(cf.resolveChoice("chat-1", "9")).toBeNull();
    expect(cf.resolveChoice("chat-1", "hello")).toBeNull();
  });

  it("enquiry-watch _deliver degrades to text on a channel without sendWithKeyboard", async () => {
    const ew = require("../../email/enquiry-watch.js");
    const texts = [];
    const sender = {
      async send(t) {
        texts.push(t);
        return { ok: true };
      },
    };
    const ok = await ew.deliverCard(CARD, sender);
    expect(ok).toBe(true);
    expect(texts.length).toBe(1);
    expect(texts[0]).toContain("1. ✍️ 回覆");
  });
});
