// ============================================
// YOY LINE Channel Handler
// Triple-Guard: init guard + message dedup + connection guard
// Webhook-based — requires HTTPS public URL (Cloudflare Tunnel)
// Uses replyMessage (FREE) when possible, pushMessage as fallback
// ============================================

const http = require("http");
const crypto = require("crypto");
const logger = require("../runtime/logger.js");
const { isDuplicate } = require("./dedup-window.js");

// One bounded failure log per failure: console.* bypasses the file logger, and
// packaged Electron has no stdout, so a console.error here is a silent catch.
const logFail = (label, detail = "") => logger.warn("[LINE] " + label + ":", detail);
const { attachWebhookPortFallback } = require("./webhook-port-fallback.js");
const { readBoundedWebhookBody } = require("./webhook-body-guard.js");

class LINEHandler {
  constructor() {
    this.channelSecret = null;
    this.channelAccessToken = null;
    this.relay = null;
    this.initialized = false;
    this.processedMessages = new Set();
    this.webhookServer = null;
    this.webhookPort = 3101; // LINE webhook port
  }

  init(config, relay) {
    if (this.initialized) {
      logger.debug("[LINE] Already initialized, skipping duplicate init");
      return;
    }

    const lineConfig = config.channels?.line || config.channel?.line;
    if (!lineConfig?.enabled || !lineConfig.channelAccessToken) {
      logger.debug("[LINE] Not configured or disabled");
      return;
    }

    this.channelSecret = lineConfig.channelSecret || "";
    this.channelAccessToken = lineConfig.channelAccessToken;
    this.relay = relay;
    this.initialized = true;

    logger.debug("[LINE] Initialized");
    this._startWebhookServer();
  }

  // Start local HTTP server for webhook
  _startWebhookServer() {
    if (this.webhookServer) return;

    this.webhookServer = http.createServer((req, res) => {
      if (req.method === "POST" && req.url === "/webhook/line") {
        readBoundedWebhookBody(req, res, "Line", (body) => {
          // Verify signature
          if (this.channelSecret && req.headers["x-line-signature"]) {
            const sig = crypto.createHmac("sha256", this.channelSecret).update(body).digest("base64");
            if (sig !== req.headers["x-line-signature"]) {
              logFail("Invalid signature", "rejected");
              res.writeHead(403);
              res.end();
              return;
            }
          }

          res.writeHead(200);
          res.end("OK"); // Respond within 2 seconds

          try {
            const data = JSON.parse(body);
            if (data.events) {
              for (const event of data.events) {
                this._handleEvent(event);
              }
            }
          } catch (e) {
            logFail("Parse error", e.message);
          }
        });
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    this.webhookServer.listen(this.webhookPort, () => {
      logger.debug("[LINE] Webhook server listening on port " + this.webhookPort);
      logger.debug("[LINE] Configure webhook URL: https://YOUR_DOMAIN/webhook/line");
    });

    // EADDRINUSE ladder + non-port error logging live in the shared owner.
    attachWebhookPortFallback("LINE", this.webhookServer, this, logFail);
  }

  // [W1210] before-quit calls `.stop()` (main/shutdown-orchestrator.js) but this
  // class had NO teardown at all, so every quit logged
  // "[main:4582] TypeError: handler.stop is not a function" and the http.Server
  // started by _startWebhookServer() was never closed on the quit path.
  // Close the server we own, drop the reference so a later init()/restart() can
  // start a fresh one, and leave lifecycle flags consistent with WeixinHandler.
  stop() {
    const server = this.webhookServer;
    this.webhookServer = null;
    this.connected = false;
    this.initialized = false;
    if (!server) return;
    try {
      // close() only stops NEW connections; drop sockets already kept alive so
      // the listener callback can finish promptly on the quit path.
      if (typeof server.closeAllConnections === "function") server.closeAllConnections();
      server.close(() => {
        logger.debug("[LINE] Webhook server closed");
      });
    } catch (e) {
      logger.error("[LINE] Webhook server close error: " + e.message);
    }
  }

  // Handle LINE webhook event
  async _handleEvent(event) {
    if (event.type !== "message") return;

    // DEDUP (window owner: dedup-window.js)
    const msgId = event.webhookEventId || event.message?.id || String(Date.now());
    if (isDuplicate(this, msgId)) return;

    const replyToken = event.replyToken;
    const userId = event.source?.userId;
    let text = "";
    const attachments = [];

    if (event.message.type === "text") {
      text = event.message.text || "";
    } else if (["image", "video", "audio", "file"].includes(event.message.type)) {
      // Download content immediately — LINE deletes after unknown period
      const attachment = await this._downloadContent(event.message.id, event.message.type);
      if (attachment) attachments.push(attachment);
      text = "[Sent " + event.message.type + "]";
    } else if (event.message.type === "sticker") {
      text = "[Sticker: " + (event.message.keywords?.join(", ") || event.message.stickerId) + "]";
    } else if (event.message.type === "location") {
      text =
        "[Location: " +
        (event.message.title || "") +
        " " +
        event.message.latitude +
        "," +
        event.message.longitude +
        "]";
    }

    if (!text && attachments.length === 0) return;

    logger.debug("[LINE] Received: " + text.substring(0, 50));

    // Store reply token for immediate reply (expires in ~1 min, single use)
    this._lastReplyToken = replyToken;
    this._lastUserId = userId;

    if (this.relay) {
      await this.relay.receiveMessage("line", {
        text: text,
        messageId: msgId,
        userId: userId,
        replyToken: replyToken,
        attachments: attachments.length > 0 ? attachments : undefined,
      });
    }
  }

  // Download content from LINE
  async _downloadContent(messageId, type) {
    try {
      const url = "https://api-data.line.me/v2/bot/message/" + messageId + "/content";
      const resp = await fetch(url, {
        signal: AbortSignal.timeout(60000),
        headers: { Authorization: "Bearer " + this.channelAccessToken },
      });
      if (!resp.ok) return null;

      const buffer = Buffer.from(await resp.arrayBuffer());
      const contentType = resp.headers.get("content-type") || "application/octet-stream";
      const base64 = buffer.toString("base64");

      logger.debug("[LINE] Downloaded " + type + " (" + Math.round(buffer.length / 1024) + "KB)");
      return {
        url: "data:" + contentType + ";base64," + base64,
        type: contentType.startsWith("image") ? "image" : "file",
        mime: contentType,
        size: buffer.length,
      };
    } catch (e) {
      logFail("Content download error", e.message);
      return null;
    }
  }

  // Send message — use replyMessage (FREE) if token available, otherwise pushMessage
  async send(message) {
    if (!this.channelAccessToken) return;

    try {
      // Try replyMessage first (FREE, doesn't count toward quota)
      if (this._lastReplyToken) {
        const token = this._lastReplyToken;
        this._lastReplyToken = null; // Single use

        const ok = await this._replyMessage(token, message);
        if (ok) return;
        // If reply failed (token expired), fall through to push
      }

      // Fallback: pushMessage (counts toward monthly quota)
      if (this._lastUserId) {
        await this._pushMessage(this._lastUserId, message);
      }
    } catch (e) {
      logFail("Send exception", e.message);
    }
  }

  // Single owner of LINE's POST scaffolding (endpoint, 30s timeout, JSON, auth).
  async _post(path, payload, retryKey) {
    try {
      return await fetch("https://api.line.me/v2/bot/message/" + path, {
        method: "POST",
        signal: AbortSignal.timeout(30000),
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + this.channelAccessToken,
          ...(retryKey ? { "X-Line-Retry-Key": retryKey } : {}),
        },
        body: JSON.stringify(payload),
      });
    } catch (e) {
      logFail("API request failed", path + ": " + e.message);
      return null;
    }
  }

  // Reply is FREE, else push COSTS quota — path is the only difference.
  async _replyMessage(replyToken, text) {
    const resp = await this._post("reply", {
      replyToken: replyToken,
      messages: [{ type: "text", text: text.substring(0, 5000) }],
    });
    return Boolean(resp?.ok);
  }

  async _pushMessage(userId, text) {
    const resp = await this._post(
      "push",
      {
        to: userId,
        messages: [{ type: "text", text: text.substring(0, 5000) }],
      },
      crypto.randomUUID(),
    ); // retry key so LINE de-dupes a re-sent push
    if (resp && !resp.ok) {
      const err = await resp.json().catch(() => ({}));
      logFail("Push error", err.message || resp.status);
    }
  }
}

module.exports = { LINEHandler };
