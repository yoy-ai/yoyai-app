"use strict";
/**
 * Card fallback — when a channel cannot render interactive cards (inline
 * keyboard), degrade the card to plain text with numbered options instead of
 * silently dropping it.
 *
 * WHY [Boss directive 2026-12-24]: every card delivery path today calls
 * `sender.sendWithKeyboard(...)`. Only the Telegram handler implements that
 * method. Any other channel — the desktop chatroom adapter, a future
 * Slack/Discord adapter — has no such method, so the card is dropped with a
 * debug log and the user never learns an enquiry arrived. This module is the
 * single degrade path: try the native card, and when the channel cannot take
 * it, send the same content as plain text with numbered options.
 *
 * CONTRACT
 *   supportsCards(sender)            → boolean — does this sender render buttons?
 *   flattenButtons(card)             → [{ text, callback_data }] in reading order
 *   renderCardAsText(card)           → plain text + "1. <label>" lines + a hint
 *   deliverCard(sender, card, opts)  → { ok, mode: "card"|"text", error? }
 *   rememberChoices(chatKey, buttons) → push one pending choice set (LIFO)
 *   resolveChoice(chatKey, n)        → the NEWEST set's nth button (peek)
 *   consumeChoice(chatKey, n)        → same, and pop that set (use after a reply)
 *   clearChoices(chatKey)            → drop every pending set for that chat
 *
 * WHY the stack [Boss 2026-12-24, second pass]: a briefing delivers several
 * cards in one run (up to MAX_OPEN_ITEM_CARDS). The map used to hold ONE entry
 * per chatKey, so each new card overwrote the previous one — typing "1"
 * resolved against the LAST card only, and an earlier card could never be
 * answered. It is now one stack per chatKey (newest first), matching the
 * "one card at a time, in the order they were shown" flow.
 *
 * deliverCard also mirrors every delivered card into the main chatroom history
 * (interactive-card-mirror) — one choke point, so a card that fell back to
 * plain text on the desktop chatroom still shows as a card there.
 *
 * Fail-open everywhere: this runs inside timers; it must never throw.
 */

const CHOICE_TTL_MS = 30 * 60 * 1000;
const MAX_CHOICE_KEYS = 50;
const MAX_CHOICES_PER_KEY = 10;

/** @type {Map<string, Array<{buttons: Array<{text:string,callback_data:string}>, at: number}>>} */
const _choices = new Map();

/** Does this sender render interactive cards (inline buttons)? */
function supportsCards(sender) {
  return !!sender && typeof sender.sendWithKeyboard === "function";
}

/** Flatten a card's inline_keyboard into reading-order buttons. */
function flattenButtons(card) {
  const rows = card && card.reply_markup && card.reply_markup.inline_keyboard;
  if (!Array.isArray(rows)) return [];
  const out = [];
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    for (const b of row) {
      if (!b || !b.text) continue;
      out.push({ text: String(b.text), callback_data: String(b.callback_data || "") });
    }
  }
  return out;
}

/** Render a card as plain text with numbered options (the fallback shape). */
function renderCardAsText(card) {
  const text = String((card && card.text) || "").trim();
  const buttons = flattenButtons(card);
  if (!buttons.length) return text;
  const lines = buttons.map((b, i) => `${i + 1}. ${b.text}`);
  return `${text}\n\n${lines.join("\n")}\n\n回覆數字揀（例：1）`;
}

function _prune() {
  const now = Date.now();
  for (const [k, list] of _choices) {
    if (!Array.isArray(list)) {
      _choices.delete(k);
      continue;
    }
    const keep = list.filter((v) => v && now - v.at <= CHOICE_TTL_MS);
    if (keep.length === 0) _choices.delete(k);
    else if (keep.length !== list.length) _choices.set(k, keep);
  }
  while (_choices.size > MAX_CHOICE_KEYS) {
    const first = _choices.keys().next();
    if (first.done) break;
    _choices.delete(first.value);
  }
}

/** Remember the numbered options for a chat (stacked — the newest card wins). */
function rememberChoices(chatKey, buttons) {
  try {
    if (!chatKey || !Array.isArray(buttons) || !buttons.length) return false;
    const key = String(chatKey);
    const list = Array.isArray(_choices.get(key)) ? _choices.get(key) : [];
    list.push({ buttons, at: Date.now() });
    while (list.length > MAX_CHOICES_PER_KEY) list.shift();
    _choices.set(key, list);
    _prune();
    return true;
  } catch (_) {
    return false; // fail-open: the text card is still readable without the map
  }
}

/** "1" / "1." / "１" → the number it stands for (null when it is not a number). */
function _parseNumber(text) {
  const m = String(text || "")
    .trim()
    .match(/^[\uFF11-\uFF191-9]\d*\.?$/);
  if (!m) return null;
  const n = parseInt(
    String(text).replace(/[\uFF10-\uFF19]/g, (d) =>
      String("\uFF10\uFF11\uFF12\uFF13\uFF14\uFF15\uFF16\uFF17\uFF18\uFF19".indexOf(d)),
    ),
    10,
  );
  return Number.isFinite(n) ? n : null;
}

/** Resolve a typed number against the NEWEST pending card (no mutation). */
function resolveChoice(chatKey, text) {
  try {
    const list = _choices.get(String(chatKey));
    if (!Array.isArray(list) || !list.length) return null;
    const entry = list[list.length - 1];
    if (!entry || Date.now() - entry.at > CHOICE_TTL_MS) {
      _choices.delete(String(chatKey));
      return null;
    }
    const n = _parseNumber(text);
    if (n === null || n < 1 || n > entry.buttons.length) return null;
    return entry.buttons[n - 1];
  } catch (_) {
    return null; // fail-open
  }
}

/** Resolve AND pop the newest pending card — use when the reply is consumed. */
function consumeChoice(chatKey, text) {
  try {
    const btn = resolveChoice(chatKey, text);
    if (!btn) return null;
    const key = String(chatKey);
    const list = _choices.get(key);
    if (Array.isArray(list) && list.length) {
      list.pop();
      if (list.length === 0) _choices.delete(key);
      else _choices.set(key, list);
    }
    return btn;
  } catch (_) {
    return null; // fail-open
  }
}

function clearChoices(chatKey) {
  _choices.delete(String(chatKey));
}

/** Mirror a delivered card into the main chatroom history (never throws). */
function _mirror(sender, card) {
  try {
    const mirror = require("../chatroom/interactive-card-mirror");
    if (!mirror || typeof mirror.mirrorCard !== "function") return;
    mirror.mirrorCard({
      text: card.text,
      replyMarkup: card.reply_markup,
      source: String((sender && sender.channel) || "unknown"),
    });
  } catch (e) {
    console.debug("[card-fallback] mirror skipped: " + ((e && e.message) || e));
  }
}

/**
 * Deliver a card, degrading to numbered text when the channel cannot render it.
 * @returns {Promise<{ok:boolean, mode?:'card'|'text', fallback?:boolean, error?:string}>}
 */
async function deliverCard(sender, card, opts = {}) {
  if (!card || !card.text) return { ok: false, error: "empty card" };

  if (supportsCards(sender)) {
    try {
      const res = await sender.sendWithKeyboard(card.text, card.reply_markup, { plain: true });
      if (!(res && res.ok === false)) {
        _mirror(sender, card);
        return { ok: true, mode: "card" };
      }
    } catch (e) {
      // fall through to the text degrade path (record why for the debug log)
      console.debug("[card-fallback] native card threw: " + ((e && e.message) || e));
    }
  }

  const text = renderCardAsText(card);
  if (sender && typeof sender.send === "function") {
    try {
      const res = await sender.send(text);
      if (!(res && res.ok === false)) {
        if (opts.chatKey) rememberChoices(opts.chatKey, flattenButtons(card));
        _mirror(sender, card);
        return { ok: true, mode: "text", fallback: true };
      }
      return { ok: false, error: "text fallback send failed" };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  }

  return { ok: false, error: "no delivery path" };
}

module.exports = {
  supportsCards,
  flattenButtons,
  renderCardAsText,
  deliverCard,
  rememberChoices,
  resolveChoice,
  consumeChoice,
  clearChoices,
  CHOICE_TTL_MS,
};
