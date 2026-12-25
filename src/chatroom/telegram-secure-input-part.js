"use strict";
/**
 * telegram-secure-input-part.js — yoyv: secure-input-card callback handler.
 *
 * WHY IT LIVES HERE [2026-12-23]: telegram.js sits under a hard 40,960B size red
 * line (r37 G5 / P3-159 G1). Wiring the secure-input card must not push it over,
 * so the handler is a prototype mixin applied from telegram.js in ONE line —
 * the same pattern as telegram-send-parts.js.
 */

const logger = require("../runtime/logger");

class TelegramSecureInputPart {
  /**
   * Handle a secure-input card button tap (yoyv: prefix).
   * The form button is a URL button, so only Cancel ever comes back here.
   * Answers the callback so the Telegram spinner stops.
   */
  async _handleSecureInputCallback(cbq) {
    const sc = require("../runtime/secure-input-card");
    let res = { ok: false, text: "This card has expired." };
    try {
      res = sc.handleCallback(cbq);
    } catch (e) {
      logger.error("[Telegram] secure-input callback error: " + e.message);
    }
    try {
      await this._tgApi("answerCallbackQuery", {
        callback_query_id: cbq.id,
        text: (res && res.text) || "",
        show_alert: false,
      });
    } catch (e) {
      logger.error("[Telegram] answerCallbackQuery error: " + e.message);
    }
    return res;
  }
}

/** Register the Telegram instance as this module's card sender (fail-open). */
function attachSecureInputSender(instance) {
  try {
    require("../runtime/secure-input-card").setSender(instance);
  } catch (e) {
    console.debug("[telegram] secure-input-card sender skipped:", (e && e.message) || e);
  }
}

function applyTelegramSecureInputPart(Target) {
  const src = TelegramSecureInputPart.prototype;
  for (const key of Object.getOwnPropertyNames(src)) {
    if (key === "constructor") continue;
    Object.defineProperty(Target.prototype, key, Object.getOwnPropertyDescriptor(src, key));
  }
}

module.exports = { applyTelegramSecureInputPart, attachSecureInputSender };
