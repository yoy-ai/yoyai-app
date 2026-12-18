// ============================================
// YOY Zalo Channel Handler
// Triple-Guard: init guard + message dedup + connection guard
// Webhook-based — requires HTTPS public URL
// Access token expires every 1 HOUR — auto-refresh required
// ============================================

const http = require("http");
const logger = require('../runtime/logger.js');
const { readBoundedWebhookBody } = require("./webhook-body-guard.js");
const { attachWebhookPortFallback } = require("./webhook-port-fallback.js");
// DEDUP owner: isDuplicate() is called in _handleEvent. This require was
// the one thing the 12-handler dedup fold (2026-11-17) missed on this
// handler, so the guard threw ReferenceError on every inbound event.
const { isDuplicate } = require("./dedup-window.js");

// Non-port webhook server errors were dropped on the floor by the old hand
// copy; one bounded failure log per failure, same discipline as line.js.
const logFail = (label, detail = "") => logger.warn("[Zalo] " + label + ":", detail);

class ZaloHandler {
  constructor() {
    this.appId = null;
    this.appSecret = null;
    this.oaId = null;
    this.relay = null;
    this.initialized = false;
    this.processedMessages = new Set();
    this.webhookServer = null;
    this.webhookPort = 3105;
    this.accessToken = null;
    this.refreshToken = null;
    this.tokenExpiry = 0;
  }

  init(config, relay) {
    if (this.initialized) {
      logger.debug("[Zalo] Already initialized, skipping");
      return;
    }

    const zaloConfig = config.channels?.zalo || config.channel?.zalo;
    if (!zaloConfig?.enabled || !zaloConfig.appId) {
      logger.debug("[Zalo] Not configured or disabled");
      return;
    }

    this.appId = zaloConfig.appId;
    this.appSecret = zaloConfig.appSecret;
    this.oaId = zaloConfig.oaId || "";
    this.relay = relay;
    this.initialized = true;

    logger.debug("[Zalo] Initialized");
    this._refreshToken().then(() => this._startWebhookServer());
  }

  // Get access token — expires every 1 HOUR
  async _refreshToken() {
    try {
      const resp = await fetch("https://openapi.zalo.me/v2.0/oa/getaccesstoken", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "app_id=" + this.appId + "&app_secret=" + this.appSecret + "&grant_type=client_credentials",
        signal: AbortSignal.timeout(15000),
      });
      const data = await resp.json();

      if (data.access_token) {
        this.accessToken = data.access_token;
        this.refreshToken = data.refresh_token;
        this.tokenExpiry = Date.now() + ((data.expires_in || 3600) - 60) * 1000;
        logger.debug("[Zalo] Token obtained, expires in " + (data.expires_in || 3600) + "s");

        // Schedule refresh 50 minutes from now (token lasts 1 hour)
        setTimeout(() => this._refreshToken(), Math.max((data.expires_in || 3600) - 600, 60) * 1000);
      } else {
        console.error("[Zalo] Token error:", data.message || JSON.stringify(data));
      }
    } catch (e) {
      console.error("[Zalo] Token refresh error:", e.message);
    }
  }

  _ensureToken() {
    if (!this.accessToken || Date.now() > this.tokenExpiry) return this._refreshToken();
    return Promise.resolve();
  }

  _startWebhookServer() {
    if (this.webhookServer) return;

    this.webhookServer = http.createServer((req, res) => {
      if (req.method === "POST" && req.url === "/webhook/zalo") {
        readBoundedWebhookBody(req, res, "Zalo", (body) => {
          res.writeHead(200);
          res.end("ok");

          try {
            const data = JSON.parse(body);
            if (data.event_name) this._handleEvent(data);
          } catch (e) {
            console.error("[Zalo] Parse error:", e.message);
          }
        });
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    this.webhookServer.listen(this.webhookPort, () => {
      logger.debug("[Zalo] Webhook server on port " + this.webhookPort);
    });

    // EADDRINUSE ladder lives in the shared owner (also logs non-port errors,
    // which this hand copy used to drop on the floor entirely).
    attachWebhookPortFallback("Zalo", this.webhookServer, this, logFail);
  }

  async _handleEvent(event) {
    const eventName = event.event_name;
    const sender = event.sender;

    if (eventName === "user_send_text" || eventName === "user_send_image" || eventName === "user_send_file") {
      const msgId = event.message?.msg_id || String(Date.now());

      // DEDUP (window owner: dedup-window.js)
      if (isDuplicate(this, msgId)) return;

      let text = "";
      if (eventName === "user_send_text") {
        text = event.message?.text || "";
      } else if (eventName === "user_send_image") {
        text = "[Sent an image]";
      } else if (eventName === "user_send_file") {
        text = "[Sent a file]";
      }

      if (!text) return;

      this._lastUserId = sender?.user_id;

      logger.debug("[Zalo] Received: " + text.substring(0, 50));

      if (this.relay) {
        await this.relay.receiveMessage("zalo", {
          text: text,
          messageId: msgId,
          userId: sender?.user_id,
        });
      }
    }
  }

  async send(message) {
    if (!this._lastUserId) return;
    await this._ensureToken();
    if (!this.accessToken) return;

    try {
      const resp = await fetch("https://openapi.zalo.me/v3.0/oa/message/cs", {
        method: "POST",
        headers: { "Content-Type": "application/json", access_token: this.accessToken },
        body: JSON.stringify({
          recipient: { user_id: this._lastUserId },
          message: { text: message.substring(0, 5000) },
        }),
        signal: AbortSignal.timeout(30000),
      });
      const data = await resp.json();
      if (data.error !== 0) console.error("[Zalo] Send error:", data.message);
    } catch (e) {
      console.error("[Zalo] Send exception:", e.message);
    }
  }

  stop() {
    if (this.webhookServer) {
      this.webhookServer.close();
      this.webhookServer = null;
    }
    this.initialized = false;
    this.processedMessages.clear();
    logger.debug("[Zalo] Stopped");
  }

  restart(config, relay) {
    this.stop();
    this.relay = relay || this.relay;
    this.init(config, this.relay);
  }
}

module.exports = { ZaloHandler };
