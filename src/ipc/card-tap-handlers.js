"use strict";
/**
 * card-tap-handlers.js — IPC bridge for a card button tap from the main chatroom.
 *
 * The renderer's interactive card buttons were `disabled` (visible, dead). This
 * exposes the SAME handler the Telegram path uses (card-tap-router →
 * reply-card.handleCallbackQuery), so one tap behaves identically in both places.
 *
 * Channel: "card-tap"  payload: { data: "<callback_data>" }
 * Returns the router result so the renderer can redraw the card in place.
 */

const logger = require("../runtime/logger");

function registerCardTapHandlers(ipcMain) {
  ipcMain.handle("card-tap", async (_event, payload) => {
    try {
      const data = payload && typeof payload === "object" ? payload.data : payload;
      const { dispatchCardTap } = require("../chatroom/card-tap-router");
      return await dispatchCardTap(data);
    } catch (e) {
      logger.debug("[card-tap] ipc failed: " + ((e && e.message) || e));
      return { ok: false, family: "error", reason: String((e && e.message) || e) };
    }
  });
}

module.exports = { registerCardTapHandlers };
