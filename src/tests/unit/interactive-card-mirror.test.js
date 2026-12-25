"use strict";
/**
 * interactive-card-mirror.test.js
 * [Boss directive 2026-12-24] Interactive cards (email topic / draft /
 * secure-input) were delivered to Telegram only — the main chatroom showed
 * none. These tests pin the channel-neutral mirror that writes them into the
 * main chatroom history (msg.richCards[] kind "interactive").
 */

const path = require("path");
const mirror = require(path.join(__dirname, "../../chatroom/interactive-card-mirror.js"));

describe("interactive-card-mirror", () => {
  afterEach(() => {
    delete global.chatroomRelay;
  });

  it("normalises a Telegram inline_keyboard into neutral buttons", () => {
    const buttons = mirror.toNeutralButtons({
      inline_keyboard: [
        [
          { text: "✍️ Reply", callback_data: "yoye:1:reply" },
          { text: "🚫 Not needed", callback_data: "yoye:1:skip" },
        ],
        [{ text: "Open", url: "https://example.com" }],
      ],
    });
    expect(buttons).toEqual([
      { label: "✍️ Reply", data: "yoye:1:reply" },
      { label: "🚫 Not needed", data: "yoye:1:skip" },
      { label: "Open", data: "https://example.com" },
    ]);
  });

  it("returns an empty list for unknown markup shapes and never throws", () => {
    expect(mirror.toNeutralButtons(null)).toEqual([]);
    expect(mirror.toNeutralButtons("nope")).toEqual([]);
    expect(mirror.toNeutralButtons({ inline_keyboard: "nope" })).toEqual([]);
    expect(mirror.toNeutralButtons({ inline_keyboard: [[null, { text: "" }]] })).toEqual([]);
  });

  it("builds a record with kind interactive", () => {
    const rec = mirror.buildRecord({
      text: "New enquiry from a@b.com",
      replyMarkup: { inline_keyboard: [[{ text: "Reply", callback_data: "yoye:9:reply" }]] },
      source: "telegram",
    });
    expect(rec.kind).toBe("interactive");
    expect(rec.text).toBe("New enquiry from a@b.com");
    expect(rec.buttons).toEqual([{ label: "Reply", data: "yoye:9:reply" }]);
    expect(typeof rec.ts).toBe("number");
  });

  it("returns null when there is nothing to show", () => {
    expect(mirror.buildRecord({ text: "   ", replyMarkup: { inline_keyboard: [] } })).toBeNull();
    expect(mirror.buildRecord(null)).toBeNull();
  });

  it("mirrorCard writes the record into the last assistant message of the main chatroom", () => {
    const relay = {
      history: [
        { role: "user", text: "hi" },
        { role: "assistant", text: "here is your briefing" },
      ],
    };
    global.chatroomRelay = relay;

    const ok = mirror.mirrorCard({
      text: "Draft ready: Re: Belmont North fitout",
      replyMarkup: { inline_keyboard: [[{ text: "✅ Send", callback_data: "yoye:3:send" }]] },
    });

    expect(ok).toBe(true);
    const last = relay.history[1];
    expect(Array.isArray(last.richCards)).toBe(true);
    expect(last.richCards).toHaveLength(1);
    expect(last.richCards[0].kind).toBe("interactive");
    expect(last.richCards[0].buttons[0]).toEqual({ label: "✅ Send", data: "yoye:3:send" });
    // the pending queue is cleared after attach
    expect(relay._pendingRichCards.filter((c) => c.kind === "interactive")).toHaveLength(0);
  });

  it("de-duplicates an identical card within the same turn", () => {
    const relay = { history: [{ role: "assistant", text: "b" }] };
    global.chatroomRelay = relay;
    const card = {
      text: "Same card",
      replyMarkup: { inline_keyboard: [[{ text: "A", callback_data: "yoyc:1:a" }]] },
    };
    expect(mirror.mirrorCard(card)).toBe(true);
    expect(mirror.mirrorCard(card)).toBe(false);
    expect(relay.history[0].richCards).toHaveLength(1);
  });

  it("stays pending (no attach) when the chatroom has no assistant message yet", () => {
    const relay = { history: [{ role: "user", text: "only a user message" }] };
    global.chatroomRelay = relay;
    expect(mirror.mirrorCard({ text: "Card before any reply", replyMarkup: null })).toBe(true);
    expect(relay.history[0].richCards).toBeUndefined();
    expect(relay._pendingRichCards.some((c) => c.kind === "interactive")).toBe(true);
  });

  it("never throws and reports false when there is no relay", () => {
    delete global.chatroomRelay;
    expect(() => mirror.mirrorCard({ text: "x" })).not.toThrow();
    expect(mirror.mirrorCard({ text: "x" })).toBe(false);
  });

  it("sendWithKeyboard mirrors the card after a successful send", async () => {
    const parts = require(path.join(__dirname, "../../chatroom/telegram-send-parts.js"));
    const relay = { history: [{ role: "assistant", text: "briefing" }] };
    global.chatroomRelay = relay;
    const sentinel = { ok: true };
    const Handler = function Handler() {};
    parts.applyTelegramSendParts(Handler, { _tgFetch: async () => ({ ok: true, json: async () => ({ ok: true }) }) });
    Handler.prototype._sendText = async () => sentinel;

    const h = new Handler();
    const res = await h.sendWithKeyboard("Card text", {
      inline_keyboard: [[{ text: "Go", callback_data: "yoyc:7:go" }]],
    });

    expect(res).toBe(sentinel);
    expect(relay.history[0].richCards).toHaveLength(1);
    expect(relay.history[0].richCards[0].kind).toBe("interactive");
  });
});
