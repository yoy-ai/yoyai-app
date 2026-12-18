// ============================================
// YOY DingTalk (钉钉) Channel Handler
// PORTED from @openclaw-china/dingtalk (MIT, BytePioneer-AI/openclaw-china)
// Uses official dingtalk-stream SDK (DWClient) — Stream Mode, no webhook needed
// Proven pattern: DWClient + registerCallbackListener(TOPIC_ROBOT) + ACK
// ============================================

const { DWClient, TOPIC_ROBOT } = require("dingtalk-stream");
const { isDuplicate } = require("./dedup-window.js");

const logger = {
  info: (...a) => console.log("[DingTalk]", ...a),
  debug: (...a) => console.log("[DingTalk:debug]", ...a),
  error: (...a) => console.error("[DingTalk:error]", ...a),
};

class DingTalkHandler {
  constructor() {
    this.clientId = null; // appKey
    this.clientSecret = null; // appSecret
    this.robotCode = null;
    this.relay = null;
    this.initialized = false;
    this.connected = false;
    this.client = null; // DWClient instance
    this.processedMessages = new Set();
    this.accessToken = null;
    this.tokenExpiry = 0;
    this._lastConversationId = null;
    this._lastConversationType = "1";
  }

  // ------------------------------------------------------------------
  // init(config, relay) — YOY interface, kept identical
  // ------------------------------------------------------------------
  init(config, relay) {
    if (this.initialized) {
      logger.info("Already initialized, skipping duplicate init");
      return;
    }

    const dtConfig = config.channels?.dingtalk || config.channel?.dingtalk;

    if (!dtConfig?.enabled || !dtConfig.appKey || !dtConfig.appSecret) {
      logger.info("Not configured or disabled");
      return;
    }

    this.clientId = dtConfig.appKey;
    this.clientSecret = dtConfig.appSecret;
    this.robotCode = dtConfig.robotCode || dtConfig.appKey;
    this.relay = relay;
    this.initialized = true;

    logger.info("Initialized with clientId: " + this.clientId.substring(0, 8) + "...");

    this._connectStream();
  }

  // ------------------------------------------------------------------
  // Connection — official dingtalk-stream SDK (proven, auto-reconnect)
  // ------------------------------------------------------------------
  _connectStream() {
    try {
      this.client = new DWClient({
        clientId: this.clientId,
        clientSecret: this.clientSecret,
        ua: "yoyai-dingtalk",
        keepAlive: true,
        autoReconnect: true,
        debug: false,
      });

      // Register robot message callback (proven pattern)
      this.client.registerCallbackListener(TOPIC_ROBOT, (payload) => {
        this._onRobotMessage(payload);
      });

      this.client.connect().then(
        () => {
          this.connected = true;
          logger.info("Stream connected (DingTalk Stream Mode, no webhook needed)");
        },
        (err) => {
          this.connected = false;
          logger.error("Stream connect failed: " + (err?.message || err));
        },
      );
    } catch (e) {
      this.connected = false;
      logger.error("DWClient init error: " + e.message);
    }
  }

  // ------------------------------------------------------------------
  // Inbound — proven pattern: ACK + dedupe + normalize + relay
  // ------------------------------------------------------------------
  async _onRobotMessage(payload) {
    const streamMessageId = payload?.headers?.messageId;

    // ACK the stream message (required by DingTalk Stream protocol)
    if (streamMessageId && this.client) {
      try {
        this.client.socketCallBackResponse(streamMessageId, { success: true });
      } catch (err) {
        logger.error("ACK failed: " + err.message);
      }
    }

    const raw = payload?.data || {};
    const msgId = raw.msgId || streamMessageId || Date.now().toString();

    // DEDUP (window owner: dedup-window.js)
    if (isDuplicate(this, msgId)) {
      logger.debug("Skipping duplicate: " + msgId);
      return;
    }

    // Only handle text messages (proven: msgtype check)
    if (raw.msgtype && raw.msgtype !== "text") {
      logger.debug("Ignoring non-text msgtype: " + raw.msgtype);
      return;
    }

    const text = raw.text?.content || raw.content || "";
    if (!text) return;

    const senderId = raw.senderStaffId || raw.senderId || raw.senderNick || "unknown";
    const conversationId = raw.conversationId || "";

    logger.info(`Inbound from=${senderId} text="${text.substring(0, 50)}"`);

    this._lastConversationId = conversationId;
    this._lastConversationType = raw.conversationType || "1"; // 1=private, 2=group

    if (this.relay) {
      await this.relay.receiveMessage("dingtalk", {
        text: text,
        conversationId: conversationId,
        messageId: msgId,
        userId: senderId,
        senderNick: raw.senderNick,
      });
    }
  }

  // ------------------------------------------------------------------
  // Sending — official robot APIs (proven endpoints)
  // ------------------------------------------------------------------
  async _ensureToken() {
    if (this.accessToken && Date.now() < this.tokenExpiry) return this.accessToken;
    try {
      const resp = await fetch("https://api.dingtalk.com/v1.0/oauth2/accessToken", {
        method: "POST",
        signal: AbortSignal.timeout(15000),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          appKey: this.clientId,
          appSecret: this.clientSecret,
        }),
      });
      const data = await resp.json();
      if (data.accessToken) {
        this.accessToken = data.accessToken;
        this.tokenExpiry = Date.now() + ((data.expireIn || 7200) - 300) * 1000;
        logger.info("Access token obtained, expires in " + (data.expireIn || 7200) + "s");
      } else {
        logger.error("Token error: " + (data.message || JSON.stringify(data)));
      }
    } catch (e) {
      logger.error("Token refresh error: " + e.message);
    }
    return this.accessToken;
  }

  async send(message, metadata = {}) {
    if (!message) return false;
    const token = await this._ensureToken();
    if (!token) return false;

    const conversationId = metadata.conversationId || this._lastConversationId;
    const conversationType = metadata.conversationType || this._lastConversationType || "1";

    // Group message
    if (conversationType === "2" && conversationId) {
      try {
        const resp = await fetch("https://api.dingtalk.com/v1.0/robot/groupMessages/send", {
          method: "POST",
          signal: AbortSignal.timeout(30000),
          headers: {
            "Content-Type": "application/json",
            "x-acs-dingtalk-access-token": token,
          },
          body: JSON.stringify({
            robotCode: this.robotCode,
            openConversationId: conversationId,
            msg: { msgtype: "text", text: { content: message } },
          }),
        });
        const data = await resp.json();
        if (data.processQueryKey) {
          logger.info("Group message sent");
          return true;
        }
        logger.error("Group send error: " + JSON.stringify(data));
        return false;
      } catch (e) {
        logger.error("Group send exception: " + e.message);
        return false;
      }
    }

    // Single chat (oToMessages)
    try {
      const resp = await fetch("https://api.dingtalk.com/v1.0/robot/oToMessages/batchSend", {
        method: "POST",
        signal: AbortSignal.timeout(30000),
        headers: {
          "Content-Type": "application/json",
          "x-acs-dingtalk-access-token": token,
        },
        body: JSON.stringify({
          robotCode: this.robotCode,
          userIds: [metadata.userId || metadata.senderId].filter(Boolean),
          msg: { msgtype: "text", text: { content: message } },
        }),
      });
      const data = await resp.json();
      if (data.processQueryKey) {
        logger.info("Single message sent");
        return true;
      }
      logger.error("Single send error: " + JSON.stringify(data));
      return false;
    } catch (e) {
      logger.error("Single send exception: " + e.message);
      return false;
    }
  }

  // YOY relay compatibility: relay calls handler.send(message, metadata)
  async sendMessage(message, metadata) {
    return this.send(message, metadata);
  }

  // Status for get-all-channel-statuses
  getStatus() {
    return {
      channel: "dingtalk",
      enabled: this.initialized,
      connected: this.connected,
      mode: "stream-ws",
    };
  }

  // Stop/cleanup
  disconnect() {
    try {
      if (this.client) this.client.disconnect();
      this.connected = false;
      logger.info("Disconnected");
    } catch (e) {
      logger.error("Disconnect error: " + e.message);
    }
  }

  // [W1210] The shutdown orchestrator's before-quit only ever calls `.stop()`
  // (main/shutdown-orchestrator.js stopChannelHandler). This class named its
  // teardown `disconnect()`, so every quit logged
  // "[main:4579] TypeError: handler.stop is not a function". Alias to the one
  // teardown owner — same shape as WeixinHandler.stop().
  stop() {
    this.disconnect();
  }

  // Hot-reload: save-channel 後無需重啟 app
  restart(config, relay) {
    try {
      logger.info("[DingTalk] Restarting with new config");
      this.disconnect();
    } catch (e) {
      logger.error("[DingTalk] cleanup during restart: " + e.message);
    }
    // init() early-returns while initialized=true — hot-reload was a no-op.
    this.initialized = false;
    this.init(config, relay);
  }
}

module.exports = { DingTalkHandler };
