/**
 * relay-desktop-notify.js
 * AME C490 — extracted verbatim from relay.js L319-359:
 *   _markRendererReady (renderer-ready gate resolution)
 *   _notifyDesktop (safe desktop event forwarding with key/URL redaction)
 * abortCurrentMission intentionally stays in relay.js — r92 G3 pins its
 * adjacency to _processMessage. Mixin applied at bottom of relay.js.
 */
const { BrowserWindow } = require("electron");

function applyDesktopNotifyMethods(proto) {
  // ── Renderer readiness — called from ipcMain "yoy-renderer-ready" ──
  // Resolves the gate promise so receiveMessage() can stop waiting and process
  // the queued startup message with the renderer fully listening.
  proto._markRendererReady = function () {
    if (this._rendererReady) return;
    this._rendererReady = true;
    if (this._rendererReadyResolve) {
      this._rendererReadyResolve();
      this._rendererReadyResolve = null;
    }
  };

  proto._notifyDesktop = function (event, data) {
    try {
      // v1.5.84: Don't send raw tool args/results to renderer - they may contain system prompt content
      const safeData = { event };
      if (data.tool) safeData.tool = data.tool;
      if (data.durationMs) safeData.durationMs = data.durationMs;
      if (data.from) safeData.from = data.from;
      if (data.to) safeData.to = data.to;
      if (data.provider) safeData.provider = data.provider;
      if (data.model) safeData.model = data.model;
      // Safe error summary: only first 100 chars, strip any URLs/keys
      if (data.error) {
        const _safeErr = String(data.error)
          .replace(/sk-[a-zA-Z0-9]{20,}/g, "[REDACTED]")
          .replace(/https?:\/\/[^\s]+/g, "[URL]")
          .slice(0, 100);
        safeData.errorSummary = _safeErr;
      }
      // Deliberately omit: data.args, data.result, data.error (may contain system prompt content)

      const windows = BrowserWindow.getAllWindows?.() || [];
      if (windows.length > 0) {
        windows[0].webContents.send("ai-engine-event", safeData);
      }
    } catch (e) {
      // No window to receive the event, or send() threw. Bounded trail (200 cap)
      // so a dropped forward is distinguishable from a delivered one.
      const msg = String((e && e.message) || e || "unknown").slice(0, 200);
      console.log(`[relay-desktop-notify] forward skipped: ${msg}`);
    }
  };
}
module.exports = { applyDesktopNotifyMethods };
