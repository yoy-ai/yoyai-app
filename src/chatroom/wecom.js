// ============================================
// YOY WeCom (企业微信) Channel Handler
// PORTED from @openclaw-china/wecom (MIT, BytePioneer-AI/openclaw-china)
// Uses official @wecom/aibot-node-sdk — WebSocket long connection, no webhook needed
// Proven pattern: WSClient(botId, secret) + on('authenticated') + on('message.text')
// ============================================

const AiBot = require("@wecom/aibot-node-sdk");
const { isDuplicate } = require("./dedup-window.js");
const { WSClient, generateReqId } = AiBot;

const logger = {
  info: (...a) => console.log("[WeCom]", ...a),
  debug: (...a) => console.log("[WeCom:debug]", ...a),
  error: (...a) => console.error("[WeCom:error]", ...a),
};

class WeComHandler {
  constructor() {
    this.botId = null;
    this.secret = null;
    this.relay = null;
    this.initialized = false;
    this.connected = false;
    this.client = null; // WSClient instance
    this._connecting = false; // single-flight guard for _connect()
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

    const wecomConfig = config.channels?.wecom || config.channel?.wecom;
    if (!wecomConfig?.enabled) {
      logger.info("Not configured or disabled");
      return;
    }

    // AI Bot mode (proven): botId + secret
    this.botId = wecomConfig.botId || wecomConfig.bot_id || wecomConfig.corpId || null;
    this.secret = wecomConfig.secret || null;
    if (!this.botId || !this.secret) {
      logger.info("Not configured (botId + secret required)");
      return;
    }

    this.relay = relay;
    this.initialized = true;

    logger.info("Initialized with botId: " + String(this.botId).substring(0, 8) + "...");
    this._connect();
  }

  // ------------------------------------------------------------------
  // Connection — official WeCom AI Bot WebSocket SDK (proven pattern)
  // ------------------------------------------------------------------
  _connect() {
    if (this._connecting) return; // single-flight: never stack two SDK clients
    this._connecting = true;
    try {
      // Never build a second client on top of a live one: the old SDK client owns
      // its own heartbeat + reconnect timers and 8 handler closures that pin this
      // handler (and the relay it closes over).
      this._detachClient();
      this.client = new WSClient({
        botId: this.botId,
        secret: this.secret,
      });

      this.client.on("authenticated", () => {
        this.connected = true;
        logger.info("WebSocket authenticated (AI Bot mode, no webhook needed)");
      });

      // Text messages
      this.client.on("message.text", (frame) => {
        this._onMessage(frame, "text");
      });

      // Mixed (text + image)
      this.client.on("message.mixed", (frame) => {
        this._onMessage(frame, "mixed");
      });

      // Image messages
      this.client.on("message.image", (frame) => {
        this._onMessage(frame, "image");
      });

      // Voice messages
      this.client.on("message.voice", (frame) => {
        this._onMessage(frame, "voice");
      });

      // File messages
      this.client.on("message.file", (frame) => {
        this._onMessage(frame, "file");
      });

      // Connection close → mark disconnected (SDK auto-reconnects with backoff)
      this.client.on("close", () => {
        this.connected = false;
        logger.info("Connection closed (SDK will auto-reconnect)");
      });

      this.client.on("error", (err) => {
        this.connected = false;
        logger.error("WS error: " + (err?.message || err));
      });

      this.client.connect();
    } catch (e) {
      this.connected = false;
      logger.error("WSClient init error: " + e.message);
    } finally {
      this._connecting = false;
    }
  }

  // ------------------------------------------------------------------
  // Teardown — single place that settles the SDK client exactly once
  // ------------------------------------------------------------------
  _detachClient() {
    const client = this.client;
    this.client = null;
    this.connected = false;
    if (!client) return null;
    try {
      // SDK disconnect(): stops the heartbeat, clears the pending reconnect timer,
      // terminates the socket. NOTE it early-returns when `started` is false, so
      // listener removal below must never be conditional on this succeeding.
      if (typeof client.disconnect === "function") client.disconnect();
    } catch (e) {
      logger.error("Client disconnect error: " + e.message);
    }
    try {
      // Drop the 8 handler closures so a half-open client cannot keep this
      // handler (and the relay it closes over) alive after restart()/disconnect().
      if (typeof client.removeAllListeners === "function") client.removeAllListeners();
    } catch (e) {
      logger.error("Client listener cleanup error: " + e.message);
    }
    return client;
  }

  // ------------------------------------------------------------------
  // Inbound — normalize + dedupe + relay
  // ------------------------------------------------------------------
  async _onMessage(frame, type) {
    const body = frame?.body || {};
    const reqId = body.req_id || body.reqId || frame?.header?.req_id || Date.now().toString();

    // DEDUP (window owner: dedup-window.js)
    if (isDuplicate(this, reqId)) {
      logger.debug("Skipping duplicate: " + reqId);
      return;
    }

    // Extract text content by type
    let text = "";
    if (type === "text") {
      text = body.text?.content || "";
    } else if (type === "mixed") {
      const parts = body.mixed?.parts || [];
      text = parts
        .filter((p) => p.type === "text")
        .map((p) => p.content || p.text || "")
        .join(" ");
    } else if (type === "voice") {
      text = body.voice?.text || "[voice message]";
    } else {
      text = `[${type} message]`;
    }

    if (!text) return;

    const chatId = body.chat_id || body.chatId || body.conversation_id || "";
    const userId = body.sender?.user_id || body.sender?.userId || body.from?.user_id || "";

    this._lastChatId = chatId;
    this._lastUserId = userId;

    logger.info(`Inbound from=${userId} chat=${chatId} text="${text.substring(0, 50)}"`);

    if (this.relay) {
      await this.relay.receiveMessage("wecom", {
        text: text,
        chatId: chatId,
        messageId: reqId,
        userId: userId,
        raw: body,
      });
    }
  }

  // ------------------------------------------------------------------
  // Sending — active push (proven SDK method)
  // ------------------------------------------------------------------
  async send(message, metadata = {}) {
    if (!message || !this.client) return false;
    try {
      const chatId = metadata.chatId || metadata.conversationId || this._lastChatId;
      if (!chatId) return false;

      // Active push Markdown to a conversation (official SDK method)
      await this.client.sendMessage(chatId, {
        msgtype: "markdown",
        markdown: { content: message },
      });
      logger.info("Message sent to chat " + chatId);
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
      channel: "wecom",
      enabled: this.initialized,
      connected: this.connected,
      mode: "aibot-ws",
    };
  }

  // Stop/cleanup
  disconnect() {
    try {
      this._detachClient();
      logger.info("Disconnected");
    } catch (e) {
      logger.error("Disconnect error: " + e.message);
    }
  }

  // [W1210] before-quit calls `.stop()` (main/shutdown-orchestrator.js), this
  // class only had `disconnect()`, so every quit threw
  // "[main:4591] TypeError: handler.stop is not a function". Alias to the one
  // teardown owner (_detachClient) — same shape as WeixinHandler.stop().
  stop() {
    this.disconnect();
  }

  // Hot-reload: save-channel 後無需重啟 app
  restart(config, relay) {
    try {
      logger.info("[WeCom] Restarting with new config");
      this.disconnect();
    } catch (e) {
      logger.error("[WeCom] cleanup during restart: " + e.message);
    }
    // init() early-returns while initialized=true - hot-reload was a no-op.
    this.initialized = false;
    this.init(config, relay);
  }
}

module.exports = { WeComHandler };
