// ============================================
// YOY Facebook Messenger Channel Handler
// Triple-Guard: init guard + message dedup + connection guard
// Webhook-based — requires HTTPS public URL
// 24-hour messaging window, page token refresh every 60 days
// ============================================

const http = require("http");
const logger = require("../runtime/logger.js");
const { isDuplicate } = require("./dedup-window.js");
const { attachWebhookPortFallback } = require("./webhook-port-fallback.js");
const { readBoundedWebhookBody } = require("./webhook-body-guard.js");

// Non-port webhook server errors were dropped on the floor by the old hand
// copy; one bounded failure log per failure, same discipline as line.js.
const logFail = (label, detail = "") => logger.warn("[Messenger] " + label + ":", detail);
// Single owner for the error trail: one prefix, one separator, one sink, and a
// severity name so call sites read like every other log call in src/.
const messengerLog = { error: (label, detail = "") => console.error("[Messenger] " + label + ":", detail) };

class MessengerHandler {
  constructor() {
    this.pageAccessToken = null;
    this.verifyToken = null;
    this.relay = null;
    this.initialized = false;
    this.processedMessages = new Set();
    this.webhookServer = null;
    this.webhookPort = 3102;
    this.pageId = null;
    this._typingInterval = null;
    this._typingSenderId = null;
  }

  // ── Typing indicator ──────────────────────────────────────────────
  // Messenger typing_on lasts ~60s. Refresh every 50s until _stopTyping().

  async sendTypingAction(recipientId, action) {
    if (!this.pageAccessToken || !recipientId) return;
    try {
      await fetch("https://graph.facebook.com/v19.0/me/messages?access_token=" + this.pageAccessToken, {
        method: "POST",
        signal: AbortSignal.timeout(10000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipient: { id: recipientId }, sender_action: action }),
      });
    } catch (e) {
      /* typing indicator is best-effort: log and continue (never blocks the send path) */
      logger.debug("[Messenger] typing action skipped:", e?.message || e);
    }
  }

  _startTyping(senderId) {
    this._stopTyping();
    this._typingSenderId = senderId;
    this.sendTypingAction(senderId, "typing_on");
    this._typingInterval = setInterval(() => this.sendTypingAction(senderId, "typing_on"), 50000);
  }

  _stopTyping() {
    if (this._typingInterval) {
      clearInterval(this._typingInterval);
      this._typingInterval = null;
    }
    if (this._typingSenderId) {
      this.sendTypingAction(this._typingSenderId, "typing_off");
      this._typingSenderId = null;
    }
  }

  init(config, relay) {
    if (this.initialized) {
      logger.debug("[Messenger] Already initialized, skipping duplicate init");
      return;
    }

    const fbConfig = config.channels?.messenger || config.channel?.messenger;
    if (!fbConfig?.enabled || !fbConfig.pageAccessToken) {
      logger.debug("[Messenger] Not configured or disabled");
      return;
    }

    this.pageAccessToken = fbConfig.pageAccessToken;
    this.verifyToken = fbConfig.verifyToken || "yoy_verify_" + Date.now();
    this.relay = relay;
    this.initialized = true;

    logger.debug("[Messenger] Initialized");
    this._startWebhookServer();
  }

  _startWebhookServer() {
    if (this.webhookServer) return;

    this.webhookServer = http.createServer((req, res) => {
      // GET = Webhook verification
      if (req.method === "GET" && req.url.startsWith("/webhook/messenger")) {
        const url = new URL(req.url, "http://localhost");
        const mode = url.searchParams.get("hub.mode");
        const token = url.searchParams.get("hub.verify_token");
        const challenge = url.searchParams.get("hub.challenge");

        if (mode === "subscribe" && token === this.verifyToken) {
          logger.debug("[Messenger] Webhook verified!");
          res.writeHead(200, { "Content-Type": "text/plain" });
          res.end(challenge);
        } else {
          res.writeHead(403);
          res.end("Verification failed");
        }
        return;
      }

      // POST = Incoming messages
      if (req.method === "POST" && req.url === "/webhook/messenger") {
        readBoundedWebhookBody(req, res, "Messenger", (body) => {
          res.writeHead(200);
          res.end("EVENT_RECEIVED"); // ACK immediately

          try {
            const data = JSON.parse(body);
            if (data.object === "page" && data.entry) {
              for (const entry of data.entry) {
                const events = entry.messaging || [];
                for (const event of events) {
                  this._handleEvent(event);
                }
              }
            }
          } catch (e) {
            messengerLog.error("Parse error", e.message);
          }
        });
        return;
      }

      res.writeHead(404);
      res.end();
    });

    this.webhookServer.listen(this.webhookPort, () => {
      logger.debug("[Messenger] Webhook server on port " + this.webhookPort);
      logger.debug("[Messenger] Verify token: " + this.verifyToken);
    });

    attachWebhookPortFallback("Messenger", this.webhookServer, this, logFail);
  }

  async _handleEvent(event) {
    // Ignore echo of our own messages
    if (event.message?.is_echo) return;

    // Only handle messages
    if (!event.message) return;

    const msgId = event.message.mid;
    const senderId = event.sender?.id;

    // DEDUP (window owner: dedup-window.js)
    if (!msgId || isDuplicate(this, msgId)) return;

    let text = event.message.text || "";
    const attachments = [];

    // Handle attachments (single owner: _collectAttachment)
    if (event.message.attachments) {
      for (const att of event.message.attachments) {
        await this._collectAttachment(att, attachments);
      }
    }

    if (!text && attachments.length > 0) {
      text = "[Sent " + attachments.length + " attachment(s)]";
    }
    if (!text) return;

    logger.debug("[Messenger] Received from " + senderId + ": " + text.substring(0, 50));

    this._lastSenderId = senderId;

    // Show typing indicator while AI processes
    this._startTyping(senderId);

    if (this.relay) {
      await this.relay.receiveMessage("messenger", {
        text: text,
        messageId: msgId,
        userId: senderId,
        attachments: attachments.length > 0 ? attachments : undefined,
      });
    }
  }

  // Single owner for attachment download policy: only known media types with
  // a payload URL are fetched; anything else is skipped (behaviour unchanged).
  async _collectAttachment(att, attachments) {
    const KNOWN_TYPES = ["image", "audio", "file", "video"];
    if (!KNOWN_TYPES.includes(att.type) || !att.payload?.url) return;
    const media = await this._downloadMedia(att.payload.url, att.type);
    if (media) attachments.push(media);
  }

  async _downloadMedia(url, type) {
    try {
      const resp = await fetch(url, { signal: AbortSignal.timeout(60000) });
      const buffer = Buffer.from(await resp.arrayBuffer());
      const mime = resp.headers.get("content-type") || "application/octet-stream";
      return {
        url: "data:" + mime + ";base64," + buffer.toString("base64"),
        type: type === "image" ? "image" : "file",
        mime: mime,
        size: buffer.length,
      };
    } catch (e) {
      messengerLog.error("Download error", e.message);
      return null;
    }
  }

  // Send message (2000 char limit per message)
  async send(message) {
    this._stopTyping(); // stop typing indicator before sending response
    if (!this.pageAccessToken || !this._lastSenderId) return;

    try {
      const chunks = this._splitMessage(message, 1900);
      for (const chunk of chunks) {
        await this._sendAPI(this._lastSenderId, chunk);
        if (chunks.length > 1) await new Promise((r) => setTimeout(r, 500));
      }
    } catch (e) {
      messengerLog.error("Send exception", e.message);
    }
  }

  async _sendAPI(recipientId, text) {
    try {
      const resp = await fetch("https://graph.facebook.com/v19.0/me/messages?access_token=" + this.pageAccessToken, {
        method: "POST",
        signal: AbortSignal.timeout(30000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          recipient: { id: recipientId },
          message: { text: text },
        }),
      });
      const data = await resp.json();
      if (data.error) {
        messengerLog.error("Send error", data.error.message);
        // Rate limited
        if (data.error.code === 4) {
          await new Promise((r) => setTimeout(r, 5000));
        }
      }
    } catch (e) {
      messengerLog.error("API error", e.message);
    }
  }

  _splitMessage(text, maxLen) {
    if (text.length <= maxLen) return [text];
    const chunks = [];
    let remaining = text;
    while (remaining.length > 0) {
      if (remaining.length <= maxLen) {
        chunks.push(remaining);
        break;
      }
      let breakAt = remaining.lastIndexOf("\n", maxLen);
      if (breakAt < maxLen * 0.5) breakAt = remaining.lastIndexOf(" ", maxLen);
      if (breakAt < maxLen * 0.5) breakAt = maxLen;
      chunks.push(remaining.substring(0, breakAt));
      remaining = remaining.substring(breakAt).trimStart();
    }
    return chunks;
  }

  stop() {
    if (this.webhookServer) {
      this.webhookServer.close();
      this.webhookServer = null;
    }
    this.initialized = false;
    this.processedMessages.clear();
    logger.debug("[Messenger] Stopped and reset");
  }

  restart(config, relay) {
    logger.debug("[Messenger] Restarting...");
    this.stop();
    this.relay = relay || this.relay;
    this.init(config, this.relay);
  }
}

module.exports = { MessengerHandler };
