// ============================================
// YOY QQ (QQ机器人) Channel Handler
// PORTED from @openclaw-china/qqbot (MIT, BytePioneer-AI/openclaw-china)
// Uses official QQ Bot API — WebSocket gateway, no webhook needed
// Proven pattern: appAccessToken → gatewayUrl → WS (HELLO/IDENTIFY/HEARTBEAT)
// ============================================

const WebSocket = require("ws");
const crypto = require("crypto");
const { isDuplicate } = require("./dedup-window.js");

const API_BASE = "https://api.sgroup.qq.com";
const TOKEN_URL = "https://bots.qq.com/app/getAppAccessToken";

const logger = {
  info: (...a) => console.log("[QQ]", ...a),
  debug: (...a) => console.log("[QQ:debug]", ...a),
  error: (...a) => console.error("[QQ:error]", ...a),
};

class QQHandler {
  constructor() {
    this.appId = null;
    this.appSecret = null;
    this.relay = null;
    this.initialized = false;
    this.connected = false;
    this.ws = null;
    this.token = null;
    this.tokenExpiry = 0;
    this.heartbeatTimer = null;
    this.processedMessages = new Set();
    this._lastChannelId = null;
    this._lastUserId = null;
    this._connecting = false; // [W1110-A22] single-flight guard
    this._reconnectTimer = null;
  }

  // ------------------------------------------------------------------
  // init(config, relay) — YOY interface, kept identical
  // ------------------------------------------------------------------
  init(config, relay) {
    if (this.initialized) {
      logger.info("Already initialized, skipping duplicate init");
      return;
    }

    const qqConfig = config.channels?.qq || config.channel?.qq;

    if (!qqConfig?.enabled || !qqConfig.appId || !qqConfig.appSecret) {
      logger.info("Not configured or disabled");
      return;
    }

    this.appId = qqConfig.appId;
    this.appSecret = qqConfig.appSecret;
    this.relay = relay;
    this.initialized = true;

    logger.info("Initialized with appId: " + String(this.appId).substring(0, 8) + "...");
    this._connect();
  }

  // ------------------------------------------------------------------
  // Token — official QQ Bot API (proven)
  // ------------------------------------------------------------------
  async _getToken() {
    if (this.token && Date.now() < this.tokenExpiry) return this.token;
    try {
      const resp = await fetch(TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          appId: String(this.appId),
          clientSecret: this.appSecret,
        }),
        signal: AbortSignal.timeout(15000), // [PASS3-02E] token exchange - hung socket stalls all QQ sends
      });
      const data = await resp.json();
      if (data.access_token) {
        this.token = data.access_token;
        this.tokenExpiry = Date.now() + ((data.expires_in || 7200) - 300) * 1000;
        logger.info("Access token obtained, expires in " + (data.expires_in || 7200) + "s");
      } else {
        logger.error("Token error: " + JSON.stringify(data));
      }
    } catch (e) {
      logger.error("Token error: " + e.message);
    }
    return this.token;
  }

  // ------------------------------------------------------------------
  // Gateway — official QQ Bot WebSocket (proven pattern)
  // ------------------------------------------------------------------
  async _connect() {
    if (this._connecting) return; // [W1110-A22] one connect attempt at a time
    this._connecting = true;
    try {
      const token = await this._getToken();
      if (!token) return;

      // 1. Get gateway URL (proven: /gateway)
      const gwResp = await fetch(API_BASE + "/gateway", {
        headers: { Authorization: "QQBot " + token },
        signal: AbortSignal.timeout(15000), // [PASS3-02E] small metadata GET before WS connect
      });
      const gwData = await gwResp.json();
      const gatewayUrl = gwData.url;
      if (!gatewayUrl) {
        logger.error("Gateway URL fetch failed: " + JSON.stringify(gwData));
        return;
      }

      // 2. Connect WebSocket — [W1110-A22] detach the old socket first
      this._detachWs();
      this.ws = new WebSocket(gatewayUrl);
      this.ws.on("open", () => {
        logger.info("Gateway socket opened");
      });

      this.ws.on("message", (raw) => {
        let frame = null;
        try {
          frame = JSON.parse(raw.toString());
        } catch (e) {
          logger.error("[QQ] Malformed WS frame dropped: " + e.message);
          return;
        }
        try {
          this._onFrame(frame);
        } catch (e) {
          logger.error("[QQ] frame handler error: " + e.message);
        }
      });

      this.ws.on("close", () => {
        this.connected = false;
        logger.info("Gateway closed — scheduling reconnect");
        clearInterval(this.heartbeatTimer);
        this.heartbeatTimer = null; // [W1110-A22]
        this._scheduleReconnect();
      });

      this.ws.on("error", (err) => {
        this.connected = false;
        logger.error("WS error: " + (err?.message || err));
        // 'ws' emits close after error — reconnect is handled there once.
      });
    } catch (e) {
      this.connected = false;
      logger.error("Connect error: " + e.message);
    } finally {
      this._connecting = false; // [W1110-A22]
    }
  }

  // [W1110-A22] Detach the previous gateway socket before reconnecting: remove its
  // listeners first (a stale "close" must not schedule a second reconnect), then
  // terminate so a half-open socket cannot keep this handler alive.
  _detachWs() {
    const ws = this.ws;
    this.ws = null;
    this.connected = false;
    if (!ws) return;
    try {
      ws.removeAllListeners();
    } catch (e) {
      logger.error("detach listeners: " + e.message);
    }
    try {
      if (typeof ws.terminate === "function") ws.terminate();
      else ws.close();
    } catch (e) {
      logger.error("detach terminate: " + e.message);
    }
  }

  // Reconnect with capped exponential backoff (1s→2s→…→60s, reset on READY).
  // Windows sleep/resume and network flaps otherwise leave the bot offline
  // until an app restart — the old log line promised reconnect that never ran.
  _scheduleReconnect() {
    if (this._reconnectTimer) return;
    if (!this.initialized) return; // disconnected explicitly — stay down
    this._reconnectAttempts = (this._reconnectAttempts || 0) + 1;
    const delay = Math.min(1000 * 2 ** (this._reconnectAttempts - 1), 60000);
    logger.info("[QQ] Reconnecting in " + delay + "ms (attempt " + this._reconnectAttempts + ")");
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      this._connect();
    }, delay);
    if (this._reconnectTimer.unref) this._reconnectTimer.unref(); // [W1110-A22] never pin the event loop
  }

  // Handle gateway frames (HELLO → IDENTIFY → READY → messages)
  _onFrame(frame) {
    const op = frame.op;
    const data = frame.d || {};

    if (op === 10) {
      // HELLO — send IDENTIFY with intents (proven: 1<<0 guild messages | 1<<25 direct messages)
      this.ws.send(
        JSON.stringify({
          op: 2,
          d: {
            token: "QQBot " + this.token,
            intents: (1 << 0) | (1 << 25) | (1 << 30),
            shard: [0, 1],
          },
        }),
      );
      // Heartbeat
      const interval = data.heartbeat_interval || 41250;
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = setInterval(() => {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
          this.ws.send(JSON.stringify({ op: 1, d: null }));
        }
      }, interval);
      if (this.heartbeatTimer.unref) this.heartbeatTimer.unref(); // [W1110-A22] never pin the event loop
    } else if (op === 0) {
      // DISPATCH — events
      const type = data.t;
      if (type === "READY") {
        this.connected = true;
        this._reconnectAttempts = 0; // healthy again — reset backoff
        logger.info("Gateway READY (authenticated)");
      } else if (type === "MESSAGE_CREATE" || type === "DIRECT_MESSAGE_CREATE" || type === "AT_MESSAGE_CREATE") {
        this._onMessage(data.d || {});
      }
    }
  }

  // ------------------------------------------------------------------
  // Inbound — normalize + dedupe + relay
  // ------------------------------------------------------------------
  async _onMessage(msg) {
    const msgId = msg.id || msg.msg_id || Date.now().toString();

    // DEDUP (window owner: dedup-window.js)
    if (isDuplicate(this, msgId)) {
      logger.debug("Skipping duplicate: " + msgId);
      return;
    }

    const text = msg.content || "";
    if (!text) return;

    const channelId = msg.channel_id || msg.group_openid || msg.author?.id || "";
    const userId = msg.author?.id || msg.sender?.id || "";

    this._lastChannelId = channelId;
    this._lastUserId = userId;

    logger.info(`Inbound from=${userId} channel=${channelId} text="${text.substring(0, 50)}"`);

    if (this.relay) {
      await this.relay.receiveMessage("qq", {
        text: text,
        channelId: channelId,
        messageId: msgId,
        userId: userId,
        raw: msg,
      });
    }
  }

  // ------------------------------------------------------------------
  // Sending — official QQ Bot API (proven: /channels/{id}/messages)
  // ------------------------------------------------------------------
  async send(message, metadata = {}) {
    if (!message || !this.token) return false;
    try {
      const channelId = metadata.channelId || metadata.conversationId || this._lastChannelId;
      if (!channelId) return false;

      const resp = await fetch(API_BASE + "/channels/" + channelId + "/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "QQBot " + this.token,
        },
        body: JSON.stringify({
          content: message,
          msg_type: 0, // text
          msg_id: metadata.messageId || "",
        }),
        signal: AbortSignal.timeout(30000), // [PASS3-02E] user-visible send
      });
      const data = await resp.json();
      if (data.id) {
        logger.info("Message sent to channel " + channelId);
        return true;
      }
      logger.error("Send error: " + JSON.stringify(data));
      return false;
    } catch (e) {
      logger.error("Send exception: " + e.message);
      return false;
    }
  }

  // YOY relay compatibility
  async sendMessage(message, metadata) {
    return this.send(message, metadata);
  }

  // Status for get-all-channel-statuses
  getStatus() {
    return {
      channel: "qq",
      enabled: this.initialized,
      connected: this.connected,
      mode: "ws-gateway",
    };
  }

  // Stop/cleanup
  disconnect() {
    try {
      if (this._reconnectTimer) {
        clearTimeout(this._reconnectTimer);
        this._reconnectTimer = null;
      }
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
      this._detachWs(); // [W1110-A22] listeners off before close
      this.connected = false;
      logger.info("Disconnected");
    } catch (e) {
      logger.error("Disconnect error: " + e.message);
    }
  }

  // [W1210] before-quit calls `.stop()` (main/shutdown-orchestrator.js). This
  // class only had `disconnect()`, so qqHandler.stop() threw
  // "[main:4597] TypeError" — and because qq + weixin share ONE try-block
  // there, weixinHandler.stop() on the next line was unreachable: a configured
  // Weixin channel was never stopped on quit. Alias to the one teardown owner.
  stop() {
    this.disconnect();
  }

  // Hot-reload: save-channel 後無需重啟 app
  restart(config, relay) {
    try {
      logger.info("[QQ] Restarting with new config");
      this.disconnect();
    } catch (e) {
      logger.error("[QQ] cleanup during restart: " + e.message);
    }
    // init() early-returns while initialized=true — hot-reload was a no-op.
    this.initialized = false;
    this.init(config, relay);
  }
}

module.exports = { QQHandler };
