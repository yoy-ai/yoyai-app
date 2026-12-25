"use strict";
/**
 * interactive-card-mirror.js
 *
 * WHY [Boss directive 2026-12-24]: interactive cards (email topic card, draft
 * card, secure-input card) were delivered to TELEGRAM ONLY. The main chatroom
 * (the app window) never showed a single one. Root cause: the only history
 * recorder, `_recordRichCardForHistory()`, returns early when an entry has no
 * `filePath` — so every button card was dropped before it could be saved.
 *
 * This module is the single owner of the interactive-card record shape and the
 * single write path into the main chatroom history:
 *   msg.richCards[] = { kind: "interactive", text, buttons:[{label,data}], source, ts }
 *
 * Every channel calls mirrorCard() right after a card was actually delivered.
 * Never throws: a mirror failure must never break a card delivery.
 */

const logger = require("../runtime/logger");

const KIND = "interactive";

/** Normalise one Telegram inline button into a neutral {label,data} pair. */
function _oneButton(btn) {
  if (!btn || typeof btn !== "object") return null;
  const label = String(btn.text || "").trim();
  if (!label) return null;
  const data = String(btn.callback_data || btn.url || "").trim();
  return { label, data };
}

/**
 * Telegram reply_markup (inline_keyboard) — or a bare rows array — into a flat
 * neutral button list. Unknown shapes yield an empty list (never throws).
 */
function toNeutralButtons(replyMarkup) {
  let rows = [];
  if (Array.isArray(replyMarkup)) rows = replyMarkup;
  else if (replyMarkup && typeof replyMarkup === "object") {
    if (Array.isArray(replyMarkup.inline_keyboard)) rows = replyMarkup.inline_keyboard;
    else if (Array.isArray(replyMarkup.keyboard)) rows = replyMarkup.keyboard;
  }
  const out = [];
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    for (const btn of row) {
      const b = _oneButton(btn);
      if (b) out.push(b);
    }
  }
  return out;
}

/** Stable identity for a card content (used for de-duplication). */
function keyOf(record) {
  if (!record || typeof record !== "object") return "";
  const text = String(record.text || "").slice(0, 120);
  const btns = Array.isArray(record.buttons) ? record.buttons.map((b) => (b && b.data) || "").join("|") : "";
  return text + "##" + btns;
}

/** Build the history record for one interactive card. Null when there is nothing to show. */
function buildRecord(input) {
  const src = input || {};
  const text = String(src.text || "").trim();
  const buttons = toNeutralButtons(src.replyMarkup || src.keyboard);
  if (!text && buttons.length === 0) return null;
  return {
    kind: KIND,
    text,
    buttons,
    source: String(src.source || "telegram"),
    ts: Date.now(),
  };
}

/** The relay that owns the main chatroom history (may be absent in tests). */
function getRelay() {
  try {
    return (typeof global !== "undefined" && global.chatroomRelay) || null;
  } catch (e) {
    logger.debug("[card-mirror] relay lookup skipped:", (e && e.message) || e);
    return null;
  }
}

/**
 * Is an identical card already attached to the most recent assistant message?
 * (A repeat of the same card in the same turn must not re-add it.)
 */
function _inLastAssistant(relay, k) {
  try {
    const arr = relay && relay.history;
    if (!Array.isArray(arr)) return false;
    for (let i = arr.length - 1; i >= 0; i--) {
      if (!arr[i] || arr[i].role !== "assistant") continue;
      const cards = Array.isArray(arr[i].richCards) ? arr[i].richCards : [];
      return cards.some((x) => x && x.kind === KIND && keyOf(x) === k);
    }
    return false;
  } catch (e) {
    logger.debug("[card-mirror] dup check skipped:", (e && e.message) || e);
    return false;
  }
}

/**
 * Append a record to the relay's pending rich-card list (the same list the
 * existing flush reads). De-duplicated by content within the turn.
 */
function append(relay, record) {
  if (!relay || !record) return false;
  try {
    if (!Array.isArray(relay._pendingRichCards)) relay._pendingRichCards = [];
    const k = keyOf(record);
    const dup = relay._pendingRichCards.some((c) => c && c.kind === KIND && keyOf(c) === k);
    if (dup) return false;
    if (_inLastAssistant(relay, k)) return false;
    relay._pendingRichCards.push(record);
    return true;
  } catch (e) {
    logger.debug("[card-mirror] append skipped:", (e && e.message) || e);
    return false;
  }
}

/**
 * Attach every pending interactive card to the most recent assistant message of
 * the main chatroom history (same placement rule as the file rich cards —
 * right after the message that introduced them).
 */
function attachToLastAssistant(relay) {
  if (!relay) return false;
  try {
    const arr = relay.history;
    if (!Array.isArray(arr) || arr.length === 0) return false;
    const pending = Array.isArray(relay._pendingRichCards) ? relay._pendingRichCards : [];
    const mine = pending.filter((c) => c && c.kind === KIND);
    if (mine.length === 0) return false;
    for (let i = arr.length - 1; i >= 0; i--) {
      if (!arr[i] || arr[i].role !== "assistant") continue;
      if (!Array.isArray(arr[i].richCards)) arr[i].richCards = [];
      for (const c of mine) {
        const k = keyOf(c);
        const dup = arr[i].richCards.some((x) => x && x.kind === KIND && keyOf(x) === k);
        if (!dup) arr[i].richCards.push(c);
      }
      relay._pendingRichCards = pending.filter((c) => !(c && c.kind === KIND));
      if (typeof relay.saveHistory === "function") {
        try {
          relay.saveHistory();
        } catch (e) {
          logger.debug("[card-mirror] saveHistory skipped:", (e && e.message) || e);
        }
      }
      return true;
    }
    return false; // no assistant message yet — stay pending
  } catch (e) {
    logger.debug("[card-mirror] attach skipped:", (e && e.message) || e);
    return false;
  }
}

/**
 * Mirror one delivered interactive card into the main chatroom.
 * @param {{text:string, replyMarkup?:object, keyboard?:object, source?:string}} input
 * @returns {boolean} true when a record was written
 */
function mirrorCard(input) {
  const record = buildRecord(input);
  if (!record) return false;
  const relay = getRelay();
  if (!relay) return false;
  const added = append(relay, record);
  if (!added) return false;
  attachToLastAssistant(relay);
  return true;
}

module.exports = {
  KIND,
  toNeutralButtons,
  keyOf,
  buildRecord,
  append,
  attachToLastAssistant,
  mirrorCard,
};
