"use strict";

/**
 * [2026-12-23] CommonMark bold → Telegram legacy Markdown.
 *
 * Root cause: the LLM writes CommonMark (`**bold**`), but every Telegram send goes out with
 * parse_mode "Markdown" (legacy) where bold is a SINGLE asterisk. The legacy parser ignores
 * `**` (bold silently lost) or rejects the message ("can't parse entities"), and the plain-text
 * retry then shows the user raw asterisks. One pure converter in the send-safety domain, applied
 * at the single _sendText choke point, fixes both outcomes.
 */

const assert = require("assert");
const path = require("path");
const safety = require(path.join(__dirname, "../../chatroom/telegram-send-safety.js"));
const parts = require(path.join(__dirname, "../../chatroom/telegram-send-parts.js"));

describe("toTelegramMarkdown — pure converter", () => {
  it("converts CommonMark bold to legacy bold", () => {
    assert.strictEqual(safety.toTelegramMarkdown("這個 **好重要** 呀"), "這個 *好重要* 呀");
  });

  it("converts every bold run on the line", () => {
    assert.strictEqual(safety.toTelegramMarkdown("**a** 同 **b** 都係"), "*a* 同 *b* 都係");
  });

  it("leaves single-star italics alone", () => {
    assert.strictEqual(safety.toTelegramMarkdown("*italic* stays"), "*italic* stays");
  });

  it("never rewrites inline code", () => {
    assert.strictEqual(safety.toTelegramMarkdown("run `a ** b` now"), "run `a ** b` now");
  });

  it("never rewrites fenced code blocks", () => {
    const fenced = "```js\nconst x = a ** b;\n```";
    assert.strictEqual(safety.toTelegramMarkdown(fenced), fenced);
  });

  it("is idempotent (safe on the _sendChunked re-entry)", () => {
    const once = safety.toTelegramMarkdown("**hi** there");
    assert.strictEqual(once, "*hi* there");
    assert.strictEqual(safety.toTelegramMarkdown(once), once);
  });

  it("does not span newlines on an unbalanced marker", () => {
    assert.strictEqual(safety.toTelegramMarkdown("**start\nnot closed"), "**start\nnot closed");
  });

  it("passes non-strings through untouched", () => {
    assert.strictEqual(safety.toTelegramMarkdown(null), null);
    assert.strictEqual(safety.toTelegramMarkdown(undefined), undefined);
  });
});

describe("_sendText — conversion at the choke point", () => {
  beforeEach(() => parts._resetRateGateForTests());
  afterEach(() => parts._resetRateGateForTests());

  function handler(captured) {
    const Target = function Target() {};
    parts.applyTelegramSendParts(Target, {
      _tgFetch: async () => ({ json: async () => ({ ok: true }) }),
    });
    const inst = new Target();
    inst.botToken = "test";
    inst.chatId = "42";
    inst._fetchRetry = async (url, opts) => {
      captured.push(JSON.parse(opts.body));
      return { json: async () => ({ ok: true }) };
    };
    return inst;
  }

  it("sends *bold* (not **bold**) under parse_mode Markdown", async () => {
    const captured = [];
    await handler(captured)._sendText("**重要** 訊息");
    assert.strictEqual(captured.length, 1);
    assert.strictEqual(captured[0].text, "*重要* 訊息");
    assert.strictEqual(captured[0].parse_mode, "Markdown");
  });

  it("parseMode null (plain) keeps the text byte-exact and drops parse_mode", async () => {
    const captured = [];
    await handler(captured)._sendText("**重要**", { parseMode: null });
    assert.strictEqual(captured[0].text, "**重要**");
    assert.strictEqual(captured[0].parse_mode, undefined);
  });

  it("sendWithKeyboard (consent prompt) converts too", async () => {
    const captured = [];
    const inst = handler(captured);
    await inst.sendWithKeyboard("**Confirm?**", { inline_keyboard: [] });
    assert.strictEqual(captured[0].text, "*Confirm?*");
    assert.ok(captured[0].reply_markup, "keyboard must ride along");
  });
});
