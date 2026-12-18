// AME C599 — Transparency emitter band, cut from relay.js L822-834.
// in: type (string event tag), summary (human string) · out: none (IPC fan-out
// to every BrowserWindow via "yoy-learning-event") · deps: electron, lazy-required
// inside try (under node/vitest it resolves to a path string; getAllWindows
// throws -> one bounded debug line, never fatal — Phase C contract).
// Callers (this.-based siblings): relay-pm-fallback.js (topic_switch),
// relay-core-wiring.js (failover x2), relay-context-methods.js (checkpoint),
// relay-prompt-methods.js (verification_active). Zero host-internal callers.
const logger = require("../runtime/logger");

function applyPmTransparencyMethods(proto) {
  /**
   * Phase C: Transparency event emitter — sends toast notifications to renderer.
   */
  proto._emitTransparency = function (type, summary) {
    try {
      const { BrowserWindow } = require("electron");
      const wins = BrowserWindow.getAllWindows();
      for (const win of wins) {
        win.webContents.send("yoy-learning-event", { type, summary, timestamp: Date.now() });
      }
      // [REMOVED 2026-09-12] app.emit forwarding to channels — internal events stay desktop-only
    } catch (e) {
      // non-fatal by Phase C contract: one bounded line, no retry/probe
      logger.debug("[Transparency] emit failed:", e?.message ? e.message : String(e).slice(0, 80));
    }
  };
}

module.exports = { applyPmTransparencyMethods };
