const logger = require('../runtime/logger.js');
const { isDuplicate } = require("./dedup-window.js");
// ============================================
// YOYAI WhatsApp Channel Handler
// Uses Twilio or WhatsApp Business API
// Simple: Receive message -> Send to Chatroom Relay -> Get response
// ============================================

class WhatsAppHandler {
  constructor() {
    this.accountSid = null;
    this.authToken = null;
    this.phoneNumberId = null;
    this.fromNumber = null;
    this.relay = null;
    this.webhookServer = null;
    this.initialized = false;
    this.processedMessages = new Set();
  }

  // Initialize with config and chatroom relay
  init(config, relay) {
    // GUARD: Prevent duplicate initialization
    if (this.initialized) {
      logger.debug("[WhatsApp] Already initialized, skipping");
      return;
    }

    const whatsappConfig = config.channels?.whatsapp;

    if (!whatsappConfig?.enabled) {
      logger.debug("[WhatsApp] Not configured or disabled");
      return;
    }

    this.accountSid = whatsappConfig.accountSid;
    this.authToken = whatsappConfig.authToken;
    this.phoneNumberId = whatsappConfig.phoneNumberId;
    this.fromNumber = whatsappConfig.fromNumber;
    this.allowedFromNumbers = (whatsappConfig.allowedFromNumbers || []).map(String); // SENDER-GATE (2026-10-08) config wiring
    this.relay = relay;
    this.initialized = true;

    logger.debug("[WhatsApp] Initialized with phone: " + this.fromNumber);

    // Note: WhatsApp requires webhook server for incoming messages
    // This is a simplified version - production would need ngrok or public URL
  }

  // Handle incoming webhook from Twilio/WhatsApp
  async handleWebhook(body) {
    // Twilio format
    const message = body?.Body || body?.message?.text?.body;
    const from = body?.From || body?.message?.from;
    const messageId = body?.MessageSid || body?.message?.id;

    if (!message || !from) {
      logger.debug("[WhatsApp] Invalid webhook payload");
      return;
    }
    // ── SENDER-GATE (2026-10-08): only the registered number may talk to this agent (fail-closed).
    const _gateAllowed = (this.allowedFromNumbers || []).map(String);
    if (_gateAllowed.length === 0 || !_gateAllowed.includes(String(from))) {
      logger.info(`[WhatsApp] SENDER-GATE: dropped message from unauthorized number ${from}`);
      return "<Response></Response>";
    }


    // DEDUP: Skip already-processed messages (window owner: dedup-window.js)
    if (messageId && isDuplicate(this, messageId)) {
      logger.debug("[WhatsApp] Skipping duplicate: " + messageId);
      return;
    }

    logger.debug("[WhatsApp] Received from " + from + ": " + message);
    this._lastFrom = from; // Track last sender for replies

    // Send to chatroom relay
    if (this.relay) {
      await this.relay.receiveMessage("whatsapp", {
        text: message,
        from: from,
        messageId: messageId,
      });
    }

    return "<Response></Response>"; // Twilio expects XML
  }

  // Send message back to WhatsApp
  // Called by relay as send(message) — uses last sender as recipient
  async send(message) {
    if (!this.accountSid || !this.authToken) return;

    const to = this._lastFrom || this.fromNumber;
    if (!to) {
      console.error("[WhatsApp] No recipient — no messages received yet");
      return;
    }

    try {
      // Twilio WhatsApp format
      const url = `https://api.twilio.com/2010-04-01/Accounts/${this.accountSid}/Messages.json`;

      const response = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: "Basic " + Buffer.from(`${this.accountSid}:${this.authToken}`).toString("base64"),
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: (() => {
          const params = { From: this.fromNumber, To: to };
          // v1.7.0: media support — relay may pass {text, media:{url}} for images
          const mediaUrl = (message && typeof message === "object" && message.media?.url) || null;
          const bodyText = typeof message === "object" ? message.text || "" : message;
          if (mediaUrl) {
            params.MediaUrl = mediaUrl;
            if (bodyText) params.Body = bodyText;
          } else {
            params.Body = bodyText;
          }
          return new URLSearchParams(params);
        })(),
        signal: AbortSignal.timeout(30000),
      });

      const data = await response.json();
      if (data.sid) {
        logger.debug("[WhatsApp] Response sent");
      } else {
        console.error("[WhatsApp] Send error:", data.message);
      }
    } catch (e) {
      console.error("[WhatsApp] Send exception:", e.message);
    }
  }

  // Setup webhook server (optional - needs public URL)
  async startWebhookServer(port = 3000) {
    // This would require express or similar
    // For now, just log that webhook handling is ready
    logger.debug("[WhatsApp] Webhook handler ready - configure URL in Twilio console");
  }

  // Stop and reset
  stop() {
    if (this.webhookServer) {
      this.webhookServer.close();
      this.webhookServer = null;
    }
    this.initialized = false;
    this.processedMessages.clear();
    logger.debug("[WhatsApp] Stopped and reset");
  }

  // Restart with new config
  restart(config, relay) {
    logger.debug("[WhatsApp] Restarting with new config...");
    this.stop();
    this.relay = relay || this.relay;
    this.init(config, this.relay);
  }
}

// For WhatsApp Business API (alternative)
class WhatsAppBusinessHandler {
  constructor() {
    this.accessToken = null;
    this.phoneNumberId = null;
    this.relay = null;
    this.initialized = false;
    this.processedMessages = new Set();
  }

  init(config, relay) {
    if (this.initialized) {
      logger.debug("[WhatsApp Business] Already initialized, skipping");
      return;
    }
    const whatsappConfig = config.channels?.whatsapp;

    if (!whatsappConfig?.enabled || !whatsappConfig?.accessToken) {
      logger.debug("[WhatsApp Business] Not configured");
      return;
    }

    this.accessToken = whatsappConfig.accessToken;
    this.phoneNumberId = whatsappConfig.phoneNumberId;
    this.relay = relay;

    logger.debug("[WhatsApp Business] Initialized");
  }

  async handleWebhook(body) {
    // Meta WhatsApp Business format
    const entry = body?.entry?.[0];
    const changes = entry?.changes?.[0];
    const messages = changes?.value?.messages;

    if (!messages || messages.length === 0) return;

    const message = messages[0];
    const text = message?.text?.body || message?.image?.caption;
    const from = message?.from;

    if (!text || !from) return;

    logger.debug(`[WhatsApp Business] Received from ${from}: ${text}`);
    this._lastFrom = from;

    if (this.relay) {
      await this.relay.receiveMessage("whatsapp", {
        text: text,
        from: from,
        messageId: message.id,
      });
    }
  }

  async send(message) {
    if (!this.accessToken || !this.phoneNumberId) return;

    const to = this._lastFrom;
    if (!to) {
      console.error("[WhatsApp Business] No recipient — no messages received yet");
      return;
    }

    try {
      const url = `https://graph.facebook.com/v18.0/${this.phoneNumberId}/messages`;

      const response = await fetch(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: to,
          text: { body: message },
        }),
        signal: AbortSignal.timeout(30000),
      });

      const data = await response.json();
      if (data.messages?.[0]?.id) {
        logger.debug("[WhatsApp Business] Response sent");
      } else {
        console.error("[WhatsApp Business] Send error:", data);
      }
    } catch (e) {
      console.error("[WhatsApp Business] Send exception:", e.message);
    }
  }

  stop() {
    this.initialized = false;
    this.processedMessages.clear();
    logger.debug("[WhatsApp Business] Stopped and reset");
  }

  restart(config, relay) {
    this.stop();
    this.relay = relay || this.relay;
    this.init(config, this.relay);
  }
}

module.exports = { WhatsAppHandler, WhatsAppBusinessHandler };
