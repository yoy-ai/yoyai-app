"use strict";
/**
 * Telegram email-card methods — lifted out of telegram.js (r37 G5 red line).
 *
 * WHY [Boss directive 2026-12-23]: the reply card had three gaps that made it
 * feel broken to the user:
 *   1. "Reply" was a DEAD END — the handler only toasted "Drafting a reply..."
 *      and nothing was ever drafted.
 *   2. The buttons never went away — after a tap the same three choices stayed on
 *      the card, so the same prompt could be re-tapped.
 *   3. The draft (To / Cc / Subject / body) was never shown anywhere.
 *
 * reply-card.js now owns the round trip (draft → approve → send) and returns the
 * card in its new state. This mixin only does the Telegram side of it:
 * answer the tap so the spinner stops, then EDIT THE SAME MESSAGE into the new
 * card (text + keyboard). No new layer — the message that asked the question is
 * the message that shows the draft.
 *
 * Never throws: every Telegram call is wrapped, so a failed edit can never
 * break the poll loop.
 */

// What the user is told after a tap. A failure is always visible and always
// says whether anything was sent.
function _emailCardToast(res) {
  if (!res) return "Something went wrong \u2014 nothing was sent.";
  if (res.ok && res.action === "noop") return "";
  if (res.ok) return res.toast || "Done.";
  switch (res.reason) {
    case "already-resolved":
      return "Already handled.";
    case "not-found":
      return "This card has expired.";
    case "no-draft-engine":
    case "no-gateway":
      return "\u26A0\uFE0F Email is not connected on this device \u2014 nothing was sent.";
    case "draft-failed":
    case "queue-failed":
      return "\u26A0\uFE0F Could not draft a reply \u2014 tap Reply to try again.";
    case "send-failed":
      return "\u26A0\uFE0F Could not send \u2014 nothing left YOY. Tap Send to retry.";
    case "already-sent":
      return "This reply was already sent.";
    case "no-draft":
      return "Draft first: tap Reply.";
    default:
      return "Something went wrong \u2014 nothing was sent.";
  }
}

/**
 * Handle an email reply-card button tap (yoye: prefix).
 * Answers the callback so the Telegram spinner stops, then re-renders the card.
 * @returns {Promise<object>} the result from reply-card.handleCallbackQuery()
 */
async function _handleEmailCardCallback(cbq) {
  let res;
  try {
    const rc = require("../email/reply-card");
    res = await rc.handleCallbackQuery(cbq);
    if (res && res.ok) res.toast = rc.describeChoice(res.action);
  } catch (e) {
    res = { ok: false, reason: "error", error: (e && e.message) || String(e) };
  }

  // 1. Stop the spinner. The toast states the outcome, including failures.
  try {
    await this._tgApi("answerCallbackQuery", {
      callback_query_id: cbq.id,
      text: _emailCardToast(res),
      show_alert: false,
    });
  } catch (e) {
    console.debug("[telegram-email-card] toast undeliverable: " + ((e && e.message) || e)); // non-fatal: must never block the card update
  }

  // 2. Turn the SAME message into the card's new state (draft card / sent / discarded).
  const msg = (cbq && cbq.message) || null;
  const chatId = msg && msg.chat ? msg.chat.id : this.chatId;

  // 1b. \u270F\uFE0F Edit: send a Force Reply directly under the card. Telegram then
  // binds the user's next message to THIS prompt, so the draft that gets edited
  // is unambiguous even when several cards are waiting.
  if (res && res.ok && res.action === "edit" && res.prompt) {
    try {
      const sent = await this._tgApi("sendMessage", {
        chat_id: chatId,
        text: res.prompt,
        reply_markup: { force_reply: true, selective: true },
      });
      const promptMsgId = sent && (sent.message_id || (sent.result && sent.result.message_id) || null);
      const rc2 = require("../email/reply-card");
      const cardMsgId = msg && msg.message_id ? msg.message_id : null;
      if (promptMsgId) rc2.setEditPromptMessage(res.pending.id, promptMsgId, cardMsgId);
    } catch (e) {
      console.debug("[telegram-email-card] edit prompt skipped: " + ((e && e.message) || e)); // non-fatal
    }
    return res;
  }
  if (msg && msg.message_id && chatId && res.card) {
    try {
      await this._tgApi("editMessageText", {
        chat_id: chatId,
        message_id: msg.message_id,
        text: res.card.text,
        reply_markup: res.card.reply_markup,
      });
    } catch (e) {
      console.debug("[telegram-email-card] card edit skipped: " + ((e && e.message) || e)); // non-fatal: the toast already told the user the outcome
    }
  }

  // A card that has expired (swept from the store) must not keep live buttons:
  // the tap was answered with a toast, so now strip the keyboard from the message.
  if (!res.ok && res.reason === "not-found" && msg && msg.message_id && chatId) {
    try {
      await this._tgApi("editMessageText", {
        chat_id: chatId,
        message_id: msg.message_id,
        text: (msg.text || "This card has expired.") + "\n\n\u231B This card has expired.",
        reply_markup: { inline_keyboard: [] },
      });
    } catch (e) {
      console.debug("[telegram-email-card] expired-card edit skipped: " + ((e && e.message) || e)); // non-fatal
    }
  }
  return res;
}

/**
 * The user replied to an \u270F\uFE0F Edit prompt: apply the change to the draft and
 * re-render the SAME card. Returns true when the message was an edit reply
 * (so the caller stops processing it as a normal chat turn).
 * @returns {Promise<boolean>}
 */
async function _handleEmailCardEditReply(message) {
  const replied = message && message.reply_to_message;
  if (!replied || !replied.message_id || !message.text) return false;

  let rc;
  let pending;
  try {
    rc = require("../email/reply-card");
    pending = rc.pendingByEditPrompt(replied.message_id);
  } catch (e) {
    return false;
  }
  if (!pending) return false;

  let res;
  try {
    res = await rc.applyEdit(pending.id, message.text);
  } catch (e) {
    console.debug("[telegram-email-card] applyEdit failed: " + ((e && e.message) || e)); // non-fatal: the prompt is closed below
    res = { ok: false, reason: "error" };
  }

  const chatId = (message.chat && message.chat.id) || this.chatId;
  // Update the SAME card in place when we know which message it was.
  if (res && res.ok && res.card && pending.cardMessageId) {
    try {
      await this._tgApi("editMessageText", {
        chat_id: chatId,
        message_id: pending.cardMessageId,
        text: res.card.text,
        reply_markup: res.card.reply_markup,
      });
    } catch (e) {
      console.debug("[telegram-email-card] edited-card update skipped: " + ((e && e.message) || e)); // non-fatal
    }
  }
  // Close the prompt so it cannot be replied to twice.
  try {
    await this._tgApi("editMessageText", {
      chat_id: chatId,
      message_id: replied.message_id,
      text:
        res && res.ok
          ? "\u2705 Draft updated \u2014 see the card above."
          : "\u26A0\uFE0F Could not update the draft \u2014 tap \u270F\uFE0F Edit again.",
      reply_markup: { inline_keyboard: [] },
    });
  } catch (e) {
    console.debug("[telegram-email-card] prompt close skipped: " + ((e && e.message) || e)); // non-fatal
  }
  return true;
}

/**
 * [2026-12-24] Numbered-choice reply.
 *
 * When a channel cannot render inline buttons, card-fallback delivers the card
 * as plain text ("1. Reply / 2. Not needed / 3. Edit") and remembers the
 * buttons under the chatKey. This turns the user's typed number back into the
 * button's callback_data and reuses the normal card-callback round trip.
 * Returns true when the message was a numbered choice (caller stops there).
 * @returns {Promise<boolean>}
 */
const NUMBERED_CHOICE_KEY = "enquiry-watch";

async function _handleEmailCardNumberReply(message, text) {
  if (!message || !text) return false;
  if (!/^[\uFF11-\uFF191-9]\d*\.?$/.test(String(text).trim())) return false;

  let cf;
  let btn;
  try {
    cf = require("../communication/card-fallback");
    btn =
      typeof cf.consumeChoice === "function"
        ? cf.consumeChoice(NUMBERED_CHOICE_KEY, text)
        : cf.resolveChoice(NUMBERED_CHOICE_KEY, text);
  } catch (e) {
    return false;
  }
  if (!btn || !btn.callback_data) return false;

  try {
    await this._handleEmailCardCallback({ id: "numbered-reply", data: btn.callback_data, message });
  } catch (e) {
    console.debug("[telegram-email-card] numbered choice failed: " + ((e && e.message) || e)); // non-fatal
  }
  return true;
}

function applyTelegramEmailCard(Target) {
  Target.prototype._handleEmailCardCallback = _handleEmailCardCallback;
  Target.prototype._handleEmailCardEditReply = _handleEmailCardEditReply;
  Target.prototype._handleEmailCardNumberReply = _handleEmailCardNumberReply;
}

module.exports = {
  _handleEmailCardCallback,
  _handleEmailCardEditReply,
  _handleEmailCardNumberReply,
  applyTelegramEmailCard,
  _emailCardToast,
};
