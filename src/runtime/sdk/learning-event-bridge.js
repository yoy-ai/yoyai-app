/**
 * Learning event bridge — desktop renderer toast ONLY (2026-09-12).
 * Removed: app.emit forwarding to relay/Telegram (Boss directive — internal
 * learning/checkpoint noise must never reach communication apps).
 * Events are still visible in-app as subtle toasts.
 */
const { BrowserWindow } = require("electron");
const logger = require("../logger");

function notifyLearningEvent(type, data = {}) {
  try {
    // Desktop renderer toast via IPC (in-app only — never forwarded to channels)
    const wins = BrowserWindow.getAllWindows?.() || [];
    for (const win of wins) {
      try {
        win.webContents.send("yoy-learning-event", { type, ...data, timestamp: Date.now() });
      } catch (e) {
        logger.debug?.("[learning-event-bridge] renderer closed mid-send, window skipped:", e?.message);
      } // [LaneB] renderer closed mid-send → skip window (toast best-effort)
    }
  } catch (e) {
    // Non-fatal — learning events are best-effort UX notifications
    logger.warn?.("[learning-event-bridge] notifyLearningEvent failed (best-effort):", e?.message || e);
  }
}

module.exports = { notifyLearningEvent };
