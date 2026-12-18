// ============================================
// YOY Lark / Feishu (飞书) Channel Handler
// PORTED from @openclaw-china/feishu-china (MIT, BytePioneer-AI/openclaw-china)
// Uses official @larksuiteoapi/node-sdk — WSClient long connection, no webhook needed
// Proven pattern: WSClient + EventDispatcher('im.message.receive_v1') + start()
// ============================================

const lark = require("@larksuiteoapi/node-sdk");
const { isDuplicate } = require("./dedup-window.js");

const logger = {
  info: (...a) => console.log("[Lark]", ...a),
  debug: (...a) => console.log("[Lark:debug]", ...a),
  error: (...a) => console.error("[Lark:error]", ...a),
};

class LarkHandler {
  constructor() {
    this.appId = null;
    this.appSecret = null;
    this.relay = null;
    this.initialized = false;
    this.connected = false;
    this.wsClient = null;
    this.apiClient = null;
    this.processedMessages = new Set();
    this._lastChatId = null;
    this._lastUserId = null;
  }

  // ------------------------------------------------------------------
  // init(config, relay) — YOY interface, kept identical
  // ------------------------------------------------------------------
  init(config, relay) {
    if (this.initialized) {
      logger.info("Already initialized, skipping duplicate init");
      return;
    }

    const larkConfig =
      config.channels?.lark || config.channels?.feishu || config.channel?.lark || config.channel?.feishu;

    if (!larkConfig?.enabled || !larkConfig.appId || !larkConfig.appSecret) {
      logger.info("Not configured or disabled");
      return;
    }

    this.appId = larkConfig.appId;
    this.appSecret = larkConfig.appSecret;
    this.relay = relay;
    this.initialized = true;

    logger.info("Initialized with appId: " + this.appId.substring(0, 8) + "...");
    this._connect();
  }

  // ------------------------------------------------------------------
  // Connection — official Lark WSClient (proven pattern)
  // ------------------------------------------------------------------
  _connect() {
    try {
      this.wsClient = new lark.WSClient({
        appId: this.appId,
        appSecret: this.appSecret,
        loggerLevel: lark.LoggerLevel.error,
      });

      this.apiClient = new lark.Client({
        appId: this.appId,
        appSecret: this.appSecret,
      });

      const eventDispatcher = new lark.EventDispatcher({}).register({
        "im.message.receive_v1": (event) => {
          this._onMessage(event);
          return {};
        },
      });

      this.wsClient.start({ eventDispatcher });
      this.connected = true;
      logger.info("WSClient started (long connection, no webhook needed)");
    } catch (e) {
      this.connected = false;
      logger.error("WSClient init error: " + e.message);
    }
  }

  // ------------------------------------------------------------------
  // Inbound — normalize + dedupe + relay
  // ------------------------------------------------------------------
  async _onMessage(event) {
    const message = event?.message || {};
    const messageId = message.message_id || Date.now().toString();

    // DEDUP (window owner: dedup-window.js)
    if (isDuplicate(this, messageId)) {
      logger.debug("Skipping duplicate: " + messageId);
      return;
    }

    // Only text messages for now
    const messageType = message.message_type || "";
    let text = "";
    if (messageType === "text") {
      try {
        const content = JSON.parse(message.content || "{}");
        text = content.text || "";
      } catch (e) {
        text = "";
      }
    } else {
      logger.debug("Ignoring message type: " + messageType);
      return;
    }
    if (!text) return;

    const chatId = message.chat_id || "";
    const sender = event?.sender || {};
    const userId = sender.sender_id?.user_id || sender.sender_id?.open_id || sender.sender_id?.union_id || "";

    this._lastChatId = chatId;
    this._lastUserId = userId;

    logger.info(`Inbound from=${userId} chat=${chatId} text="${text.substring(0, 50)}"`);

    if (this.relay) {
      await this.relay.receiveMessage("lark", {
        text: text,
        chatId: chatId,
        messageId: messageId,
        userId: userId,
        raw: message,
      });
    }
  }

  // ------------------------------------------------------------------
  // Sending — official im.message.create API
  // ------------------------------------------------------------------
  async send(message, metadata = {}) {
    if (!message || !this.apiClient) return false;
    try {
      const chatId = metadata.chatId || metadata.conversationId || this._lastChatId;
      if (!chatId) return false;

      const resp = await this.apiClient.im.message.create({
        params: { receive_id_type: "chat_id" },
        data: {
          receive_id: chatId,
          msg_type: "text",
          content: JSON.stringify({ text: message }),
        },
      });
      logger.info("Message sent to chat " + chatId + " (msg_id: " + (resp?.data?.message_id || "?") + ")");
      return true;
    } catch (e) {
      logger.error("Send error: " + e.message);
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
      channel: "lark",
      enabled: this.initialized,
      connected: this.connected,
      mode: "ws-long-connection",
    };
  }

  // Stop/cleanup
  disconnect() {
    try {
      if (this.wsClient && typeof this.wsClient.close === "function") this.wsClient.close();
      this.connected = false;
      logger.info("Disconnected");
    } catch (e) {
      logger.error("Disconnect error: " + e.message);
    }
  }

  // [W1210] before-quit calls `.stop()` (main/shutdown-orchestrator.js), this
  // class only had `disconnect()`, so every quit threw
  // "[main:4588] TypeError: handler.stop is not a function". Alias to the one
  // teardown owner — same shape as WeixinHandler.stop().
  stop() {
    this.disconnect();
  }

  // Hot-reload: save-channel 後無需重啟 app
  restart(config, relay) {
    try {
      logger.info("[Lark] Restarting with new config");
      this.disconnect();
    } catch (e) {
      logger.error("[Lark] cleanup during restart: " + e.message);
    }
    // init() early-returns while initialized=true - hot-reload was a no-op.
    this.initialized = false;
    this.init(config, relay);
  }
}

module.exports = { LarkHandler };
