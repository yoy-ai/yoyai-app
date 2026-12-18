// Webhook port-fallback owner — the ONE EADDRINUSE retry ladder for chatroom
// channels that bind a local webhook server (LINE / Zalo / Messenger). Was
// hand-copied ×3; a fix to one copy never reached the others. On EADDRINUSE:
// bounded debug log, port++, best-effort close (a failed close is expected and
// logged at debug, never silently swallowed), server nulled so the channel's
// "if (this.webhookServer) return" guard lets the retry through, restart after
// 100ms via the channel's own _startWebhookServer. Other errors go to logFail.
const logger = require("../runtime/logger.js");

function attachWebhookPortFallback(channel, server, self, logFail) {
  server.on("error", (e) => {
    if (e.code !== "EADDRINUSE") {
      if (logFail) logFail("Server error", e.message);
      return;
    }
    logger.debug(`[${channel}] Port ${self.webhookPort} in use, trying ${self.webhookPort + 1}`);
    self.webhookPort++;
    try {
      server.close();
    } catch (_) {
      // close() on an un-listening server is expected during EADDRINUSE retry.
      logger.debug(`[${channel}] webhook close skipped:`, _?.message || _);
    }
    self.webhookServer = null; // clear guard so retry can start a new server
    setTimeout(() => self._startWebhookServer(), 100);
  });
  return server;
}

module.exports = { attachWebhookPortFallback };
