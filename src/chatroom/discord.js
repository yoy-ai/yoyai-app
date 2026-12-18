const logger = require("../runtime/logger.js");
const { isDuplicate } = require("./dedup-window.js");
// ============================================
// YOYAI Discord Channel Handler
// Simple: Receive message -> Send to Chatroom Relay -> Get response
// ============================================

// Use ws package (Electron 28 / Node 18 doesn't have native WebSocket)
let WebSocket;
try {
  WebSocket = require("ws");
} catch (e) {
  // Fallback to global WebSocket if available (Node 22+)
  logger.debug("[Discord] ws package unavailable, using global WebSocket: " + e.message);
  WebSocket = globalThis.WebSocket;
}

class DiscordHandler {
  constructor() {
    this.botToken = null;
    this.channelId = null;
    this.relay = null;
    this.ws = null;
    this.sequence = null;
    this.sessionId = null;
    this.lastHeartbeat = null;
    this.heartbeatInterval = null;
    this.initialized = false;
    this.processedMessages = new Set();
    this._typingInterval = null;
    this._typingChannelId = null;
    this._reconnectTimer = null; // [W1110-A22] single reconnect timer
  }

  // ── Typing indicator ──────────────────────────────────────────────
  // Discord typing lasts ~10s. Refresh every 8s until _stopTyping().

  async sendTyping(channelId) {
    if (!this.botToken || !channelId) return;
    try {
      await this._api(`/channels/${channelId}/typing`, { method: "POST", timeout: 10000 });
    } catch (e) {
      logger.debug("[Discord] typing indicator failed: " + e.message);
    }
  }

  _startTyping(channelId) {
    this._stopTyping();
    this._typingChannelId = channelId;
    this.sendTyping(channelId);
    this._typingInterval = setInterval(() => this.sendTyping(channelId), 8000);
  }

  _stopTyping() {
    if (this._typingInterval) {
      clearInterval(this._typingInterval);
      this._typingInterval = null;
    }
    this._typingChannelId = null;
  }

  // Initialize with config and chatroom relay
  init(config, relay) {
    // GUARD: Prevent duplicate initialization
    if (this.initialized) {
      logger.debug("[Discord] Already initialized, skipping duplicate init");
      return;
    }

    const discordConfig = config.channels?.discord;

    if (!discordConfig?.enabled || !discordConfig.botToken) {
      logger.debug("[Discord] Not configured or disabled");
      return;
    }

    this.botToken = discordConfig.botToken;
    this.channelId = discordConfig.channelId;
    this.relay = relay;
    this.initialized = true;

    logger.debug("[Discord] Initialized with bot token: " + this.botToken.substring(0, 10) + "...");

    // Start connection
    this.startConnection();
  }

  // Start WebSocket connection
  async startConnection() {
    try {
      // Get gateway from Discord API
      const data = await (await this._api("/gateway/bot")).json();

      if (!data.url) {
        logger.error("[Discord] Failed to get gateway: " + JSON.stringify(data));
        return;
      }

      logger.debug("[Discord] Connecting to gateway...");
      this.connect(data.url + "?v=10&encoding=json");
    } catch (e) {
      logger.error("[Discord] Connection error: " + e.message);
    }
  }

  // Connect to WebSocket
  connect(gatewayUrl) {
    try {
      // [W1110-A22] detach the previous socket before stacking a new one
      this._detachWs();
      this.ws = new WebSocket(gatewayUrl);

      this.ws.on("open", () => {
        logger.debug("[Discord] WebSocket connected");
      });

      this.ws.on("message", (data) => {
        let frame = null;
        try {
          frame = JSON.parse(data);
        } catch (e) {
          logger.warn("[Discord] Malformed WS frame dropped: " + e.message);
          return;
        }
        try {
          this.handleMessage(frame);
        } catch (e) {
          logger.error("[Discord] frame handler error: " + e.message);
        }
      });

      this.ws.on("close", (code, reason) => {
        logger.debug("[Discord] WebSocket closed:", code, reason);
        // Reconnect after 5 seconds — only if still initialized (stop() disables)
        if (this._reconnectTimer) return; // [W1110-A22] one pending reconnect only
        this._reconnectTimer = setTimeout(() => {
          this._reconnectTimer = null;
          if (this.initialized) this.startConnection();
        }, 5000);
        if (this._reconnectTimer.unref) this._reconnectTimer.unref(); // [W1110-A22] never pin the event loop
      });

      this.ws.on("error", (error) => {
        logger.error("[Discord] WebSocket error: " + error.message);
      });
    } catch (e) {
      logger.error("[Discord] Connect error: " + e.message);
    }
  }

  // Handle Discord WebSocket message
  handleMessage(payload) {
    const { op, d, t, s } = payload;

    // Track sequence number for heartbeats
    if (s !== null && s !== undefined) this.sequence = s;

    switch (op) {
      case 10: // Hello
        logger.debug("[Discord] Received Hello");
        this.startHeartbeat(d.heartbeat_interval);
        this.identify();
        break;

      case 11: // Heartbeat ACK
        break;

      case 0: // Dispatch
        if (t === "READY") {
          this.sessionId = d.session_id;
          this.botUserId = d.user?.id;
          logger.debug("[Discord] Ready! Session:", this.sessionId);
          // Register slash commands on first connect
          this._registerSlashCommands();
        }
        if (t === "MESSAGE_CREATE") {
          this.handleMessageCreate(d);
        }
        // v1.6.0: Handle slash command interactions
        if (t === "INTERACTION_CREATE") {
          this._handleInteraction(d);
        }
        break;

      case 7: // Reconnect
        logger.debug("[Discord] Server requested reconnect");
        if (this.ws) this.ws.close();
        break;

      case 9: // Invalid Session
        logger.debug("[Discord] Invalid session, re-identifying...");
        setTimeout(() => this.identify(), 1000 + Math.random() * 4000);
        break;
    }
  }

  // Send identification
  identify() {
    this._wsSend({
      op: 2,
      d: {
        token: this.botToken,
        intents: 33281, // GUILDS(1) + GUILD_MESSAGES(512) + DM_MESSAGES(4096) + MESSAGE_CONTENT(32768)
        properties: {
          os: "windows",
          browser: "YOY AI",
          device: "YOY AI",
        },
      },
    });
  }

  // [W1110-A22] Detach the previous gateway socket before stacking a new one.
  // Listeners come off first so the old "close" handler cannot schedule a second
  // reconnect; terminate drops the half-open handle instead of leaking it.
  _detachWs() {
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    try {
      ws.removeAllListeners();
    } catch (e) {
      logger.error("[Discord] detach listeners: " + e.message);
    }
    try {
      if (typeof ws.terminate === "function") ws.terminate();
      else ws.close();
    } catch (e) {
      logger.error("[Discord] detach terminate: " + e.message);
    }
  }

  // Start heartbeat
  startHeartbeat(interval) {
    if (this.heartbeatInterval) clearInterval(this.heartbeatInterval);
    this.heartbeatInterval = setInterval(() => {
      this._wsSend({ op: 1, d: this.sequence });
    }, interval);
    if (this.heartbeatInterval.unref) this.heartbeatInterval.unref(); // [W1110-A22] never pin the event loop
  }

  // Send WebSocket message (internal)
  _wsSend(data) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(data));
    }
  }

  // ── Single owner for Discord REST calls ───────────────────────────────────
  // Was 5 copies of the same boilerplate (base URL + Authorization + timeout
  // + JSON body). auth:false exists because the interaction callback route is
  // unauthenticated — that request must NOT gain a Bot header.
  _api(path, { method = "GET", body, timeout = 15000, auth = true } = {}) {
    const headers = auth ? { Authorization: `Bot ${this.botToken}` } : {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    return fetch(`https://discord.com/api/v10${path}`, {
      signal: AbortSignal.timeout(timeout),
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  }

  // Handle new message
  async handleMessageCreate(message) {
    // Ignore bots and system messages
    if (message.author.bot) return;
    // ── SENDER-GATE (2026-10-08): only registered user IDs may talk to this agent (fail-closed).
    const _gateAllowedUsers = (this.allowedUserIds || (this.config && this.config.allowedUserIds) || []).map(String);
    const _gateAuthorId = String(message.author?.id ?? "");
    if (!_gateAllowedUsers.includes(_gateAuthorId)) {
      logger.info(
        `[Discord] SENDER-GATE: dropped message from unauthorized user ${message.author?.username || _gateAuthorId}`,
      );
      return;
    }

    // Ignore mentions (@everyone, etc)
    if (message.mention_everyone) return;

    const hasAttachments = Array.isArray(message.attachments) && message.attachments.length > 0;
    const text = (message.content || "").trim();
    // Accept text OR attachments (image/file with no caption still reaches relay)
    if ((!text || text.startsWith("!")) && !hasAttachments) return;

    // DEDUP: Skip already-processed messages (window owner: dedup-window.js)
    if (isDuplicate(this, message.id)) return;

    const displayText = text || (hasAttachments ? "[Sent " + message.attachments.length + " file(s)]" : "");
    logger.debug("[Discord] Received: " + displayText);
    this._lastChannelId = message.channel_id; // Track for replies

    // Show typing indicator while AI processes
    this._startTyping(message.channel_id);

    // Download attachments (images + files) so relay can preprocess them
    const attachments = [];
    if (hasAttachments) {
      for (const att of message.attachments) {
        try {
          const dl = await this._downloadAttachment(att);
          if (dl) attachments.push(dl);
        } catch (e) {
          logger.debug("[Discord] Attachment download failed:", e.message);
        }
      }
    }

    // Send to chatroom relay
    if (this.relay) {
      await this.relay.receiveMessage("discord", {
        text: displayText,
        attachments: attachments.length > 0 ? attachments : undefined,
        channelId: message.channel_id,
        messageId: message.id,
        userId: message.author.id,
        username: message.author.username,
      });
    }
  }

  // Download a Discord attachment (image/file) into relay attachment shape
  async _downloadAttachment(att) {
    if (!att.url && !att.proxy_url) return null;
    const url = att.proxy_url || att.url;
    const resp = await fetch(url, { signal: AbortSignal.timeout(60000) });
    if (!resp.ok) return null;
    const mime = att.content_type || resp.headers.get("content-type") || "application/octet-stream";
    const buffer = Buffer.from(await resp.arrayBuffer());
    const name = att.filename || "attachment";
    logger.debug("[Discord] Downloaded file: " + name + " (" + Math.round(buffer.length / 1024) + "KB)");
    return {
      name: name,
      type: mime.startsWith("image") ? "image" : "file",
      mimeType: mime,
      data: "data:" + mime + ";base64," + buffer.toString("base64"),
      size: buffer.length,
    };
  }

  // ── Register Discord Slash Commands ──────────────────────────────────────
  // v1.6.0: Register application commands so users see "/" menu natively
  async _registerSlashCommands() {
    if (!this.botToken || !this.botUserId) return;
    const commands = [
      { name: "stop", description: "⛔ Stop current running task" },
      { name: "topics", description: "📋 List all topics" },
      { name: "newtopic", description: "➕ Create & switch to a new topic" },
      { name: "switch", description: "🔀 Switch to a topic" },
      { name: "home", description: "🏠 Back to HOME topic" },
      { name: "reset", description: "🔄 Full context reset" },
      { name: "sync", description: "💾 Force save all memory to disk" },
      { name: "voice", description: "🎙️ Toggle voice output on/off" },
      { name: "language", description: "🌐 Switch response language" },
      { name: "model", description: "🤖 Show or switch AI key" },
      { name: "nextkey", description: "🔄 Switch to next API key" },
      { name: "status", description: "📊 System status & info" },
      { name: "memory", description: "🧠 Memory status" },
      { name: "history", description: "📜 Recent messages" },
      { name: "safe", description: "🛡️ Toggle desktop safe mode" },
      { name: "usage", description: "💳 API usage & key stats" },
      { name: "deltopic", description: "🗑️ Delete a topic" },
      { name: "renametopic", description: "✏️ Rename a topic" },
      { name: "help", description: "❓ Show all commands" },
    ];
    try {
      // Register globally (available in all guilds)
      const data = await (
        await this._api(`/applications/${this.botUserId}/commands`, { method: "PUT", body: commands })
      ).json();
      if (Array.isArray(data)) {
        logger.debug("[Discord] Slash commands registered (" + data.length + ")");
      } else {
        logger.warn("[Discord] Slash command registration issue: " + (data.message || JSON.stringify(data)));
      }
    } catch (e) {
      logger.warn("[Discord] Slash command registration error: " + e.message);
    }
  }

  // ── Handle Discord Slash Command Interactions ─────────────────────────────
  // v1.6.0: Convert Discord interaction to text command and send to relay
  async _handleInteraction(interaction) {
    if (interaction.type !== 1) return; // Only handle APPLICATION_COMMAND (type 1)
    const commandName = interaction.data?.name;
    if (!commandName) return;

    // Acknowledge the interaction immediately (Discord requires response within 3s)
    const interactionToken = interaction.token;
    const interactionId = interaction.id;
    try {
      // DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE — shows "thinking..."
      await this._api(`/interactions/${interactionId}/${interactionToken}/callback`, {
        method: "POST",
        body: { type: 5 },
        timeout: 10000,
        auth: false,
      });
    } catch (e) {
      logger.debug("[Discord] interaction ack failed (falling back to channel): " + e.message);
    }

    // Convert to text command and send to relay — append any options (args)
    let slashText = "/" + commandName;
    const options = interaction.data?.options || [];
    if (options.length > 0) {
      const args = options
        .map((o) => (o.value !== undefined && o.value !== null ? String(o.value) : ""))
        .filter(Boolean)
        .join(" ");
      if (args) slashText += " " + args;
    }
    const channelId = interaction.channel_id;
    const userId = interaction.member?.user?.id || interaction.user?.id;
    const username = interaction.member?.user?.username || interaction.user?.username || "Discord User";

    logger.debug("[Discord] Slash command: " + slashText + " from " + username);
    this._lastChannelId = channelId;
    this._startTyping(channelId);

    if (this.relay) {
      await this.relay.receiveMessage("discord", {
        text: slashText,
        // R02-F003: slash-command events had no identity either — same swallow risk.
        messageId: interaction.id,
        channelId: channelId,
        userId: userId,
        username: username,
      });
    }
  }

  // Send message back to Discord
  async send(message) {
    this._stopTyping(); // stop typing indicator before sending response
    const targetChannel = this.channelId || this._lastChannelId;
    if (!this.botToken || !targetChannel) {
      logger.error("[Discord] No channel to send to");
      return;
    }

    try {
      const data = await (
        await this._api(`/channels/${targetChannel}/messages`, {
          method: "POST",
          body: { content: message },
          timeout: 30000,
        })
      ).json();

      if (data.id) {
        logger.debug("[Discord] Response sent");
      } else {
        logger.error("[Discord] Send error: " + JSON.stringify(data));
      }
    } catch (e) {
      logger.error("[Discord] Send exception: " + e.message);
    }
  }

  // Stop connection and reset
  stop() {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    this._detachWs(); // [W1110-A22] listeners off before close
    this.initialized = false;
    this.processedMessages.clear();
    logger.debug("[Discord] Stopped and reset");
  }

  // Restart with new config
  restart(config, relay) {
    logger.debug("[Discord] Restarting with new config...");
    this.stop();
    this.relay = relay || this.relay;
    this.init(config, this.relay);
  }
}

module.exports = { DiscordHandler };
