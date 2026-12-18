// Webhook body-intake owner — the ONE bounded (1 MiB) request-body reader for
// chatroom channels serving a local webhook (LINE / Zalo / Messenger). Was
// hand-copied x3 and had already drifted: one copy was mis-indented and logged
// the destroy failure over 4 lines vs 1, so a fix to one never reached the rest.
// Callers keep only their own protocol logic (signature check, parse, ACK).
// Contract pinned: cap 1 MiB, 413 + Connection: close, body reset, respond
// before destroy, and onBody is NEVER called once the cap tripped — which is why
// callers no longer need their own `if (bodyTooLarge) return` guard.
const logger = require("../runtime/logger.js");

const MAX_WEBHOOK_BODY = 1024 * 1024;

function readBoundedWebhookBody(req, res, label, onBody) {
  let body = "";
  let tooLarge = false;

  req.on("data", (chunk) => {
    if (tooLarge) return;
    body += chunk;
    if (body.length > MAX_WEBHOOK_BODY) {
      tooLarge = true;
      body = "";
      res.writeHead(413, { Connection: "close" });
      res.end(() => {
        try {
          req.destroy();
        } catch (destroyErr) {
          logger.debug(`[${label}] 413 body-too-large req.destroy failed: ${destroyErr?.message || destroyErr}`);
        }
      });
    }
  });

  req.on("end", () => {
    if (tooLarge) return;
    onBody(body);
  });
}

module.exports = { readBoundedWebhookBody, MAX_WEBHOOK_BODY };
