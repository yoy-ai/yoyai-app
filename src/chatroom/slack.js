const logger = require('../runtime/logger.js');
const { isDuplicate } = require("./dedup-window.js");
// ============================================
// YOY Slack Channel Handler
// Triple-Guard: init guard + message dedup + connection guard
// Uses Socket Mode (WebSocket) — no webhook/public URL needed
// ============================================

class SlackHandler {
  constructor() {
    this.botToken = null; // xoxb-... Bot token
    this.appToken = null; // xapp-... App-level token for Socket Mode
    this.channelId = null; // Default channel to send to
    this.relay = null;
    this.initialized = false;
    this.processedMessages = new Set(); // Dedup guard
    this.connected = false;
    this.ws = null;
    this.reconnectTimer = null;
    this.heartbeatTimer = null;
    this.botUserId = null; // Our bot's user ID (to ignore own messages)
    this.reconnectAttempts = 0;
    this.maxReconnectAttempts = 20;
    this.connectionUrl = null;
    this._connecting = false; // [W1110-A22] single-flight guard for socket creation
  }

  // Initialize with config and chatroom relay
  init(config, relay) {
    // GUARD: Prevent duplicate initialization
    if (this.initialized) {
      logger.debug("[Slack] Already initialized, skipping duplicate init");
      return;
    }

    const slackConfig = config.channels?.slack || config.channel?.slack;

    if (!slackConfig?.enabled || !slackConfig.botToken) {
      logger.debug("[Slack] Not configured or disabled");
      return;
    }

    this.botToken = slackConfig.botToken;
    this.appToken = slackConfig.appToken || null;
    this.channelId = slackConfig.channelId || null;
    this.relay = relay;
    this.initialized = true;

    logger.debug("[Slack] Initialized with bot token: " + this.botToken.substring(0, 12) + "...");

    // Get bot user ID first, then connect
    this._getBotInfo().then(() => {
      if (this.appToken) {
        this._connectSocketMode();
      } else {
        // Fallback: polling mode via conversations.history
        logger.debug("[Slack] No app token — using polling mode");
        this._startPolling();
      }
    });
  }

  // Get our bot's user ID so we can ignore our own messages
  async _getBotInfo() {
    try {
      const resp = await fetch("https://slack.com/api/auth.test", {
        signal: AbortSignal.timeout(15000),
        method: "POST",
        headers: { Authorization: "Bearer " + this.botToken, "Content-Type": "application/json" },
      });
      const data = await resp.json();
      if (data.ok) {
        this.botUserId = data.user_id;
        logger.debug("[Slack] Bot user ID: " + this.botUserId);
      }
    } catch (e) {
      console.error("[Slack] Auth test error:", e.message);
    }
  }

  // ========== SOCKET MODE (WebSocket) ==========

  async _connectSocketMode() {
    // GUARD: Don't create duplicate connections
    if (this.ws && this.connected) {
      logger.debug("[Slack] Already connected, skipping");
      return;
    }

    if (this._connecting) return; // [W1110-A22] a connect attempt is already in flight
    this._connecting = true;

    try {
      // Request a WebSocket URL from Slack
      const resp = await fetch("https://slack.com/api/apps.connections.open", {
        signal: AbortSignal.timeout(15000),
        method: "POST",
        headers: { Authorization: "Bearer " + this.appToken, "Content-Type": "application/x-www-form-urlencoded" },
      });
      const data = await resp.json();

      if (!data.ok) {
        console.error("[Slack] Socket Mode connection failed:", data.error);
        this._scheduleReconnect();
        return;
      }

      this.connectionUrl = data.url;
      logger.debug("[Slack] Got WebSocket URL, connecting...");

      const WebSocket = require("ws");
      // [W1110-A22] never stack a new socket on an old one — detach first
      this._detachWs();
      this.ws = new WebSocket(this.connectionUrl);

      this.ws.on("open", () => {
        logger.debug("[Slack] ✅ Socket Mode connected");
        this.connected = true;
        this.reconnectAttempts = 0;
        this._startHeartbeat();
      });

      this.ws.on("message", (raw) => {
        try {
          const payload = JSON.parse(raw.toString());
          this._handleSocketEvent(payload);
        } catch (e) {
          console.error("[Slack] Message parse error:", e.message);
        }
      });

      this.ws.on("close", (code, reason) => {
        logger.debug("[Slack] WebSocket closed:", code, reason?.toString());
        this.connected = false;
        this._stopHeartbeat();
        this._scheduleReconnect();
      });

      this.ws.on("error", (err) => {
        console.error("[Slack] WebSocket error:", err.message);
        this.connected = false;
      });
    } catch (e) {
      console.error("[Slack] Connection error:", e.message);
      this._scheduleReconnect();
    } finally {
      this._connecting = false; // [W1110-A22]
    }
  }

  // Handle Socket Mode events — MUST ACK within 1 second
  _handleSocketEvent(payload) {
    // ACK IMMEDIATELY — Slack expects acknowledgment within 3s, we do it in <100ms
    if (payload.envelope_id) {
      this._ack(payload.envelope_id);
    }

    // Handle different event types
    if (payload.type === "events_api") {
      const event = payload.payload?.event;
      if (event) this._handleMessageEvent(event);
    } else if (payload.type === "disconnect") {
      logger.debug("[Slack] Server requested disconnect, reason:", payload.reason);
      // Slack periodically disconnects — this is normal
      this.connected = false;
      this._scheduleReconnect();
    } else if (payload.type === "hello") {
      logger.debug("[Slack] Received hello — connection confirmed");
    }
  }

  // Send ACK back to Slack
  _ack(envelopeId) {
    if (this.ws && this.ws.readyState === 1) {
      // WebSocket.OPEN
      this.ws.send(JSON.stringify({ envelope_id: envelopeId }));
    }
  }

  // Handle incoming message event
  async _handleMessageEvent(event) {
    // Only handle messages (not message_changed, message_deleted, etc.)
    if (event.type !== "message" || event.subtype) return;

    // Ignore our own messages
    if (event.user === this.botUserId) return;
    if (event.bot_id) return;

    // DEDUP: Skip already-processed messages (window owner: dedup-window.js)
    const msgId = event.client_msg_id || event.ts;
    if (!msgId) return;
    if (isDuplicate(this, msgId)) {
      logger.debug("[Slack] Skipping duplicate: " + msgId);
      return;
    }

    // Check for retry header (X-Slack-Retry-Num equivalent in Socket Mode)
    // Socket Mode doesn't have retry headers, dedup via client_msg_id handles this

    // Filter: only DMs or messages in our channel
    const isDM = event.channel_type === "im";
    const isOurChannel = event.channel === this.channelId;
    if (!isDM && !isOurChannel) return;

    // Auto-capture channel ID from first DM
    if (isDM && !this.channelId) {
      this.channelId = event.channel;
      logger.debug("[Slack] Auto-captured channel: " + this.channelId);
    }

    const text = (event.text || "").trim();
    if (!text && (!event.files || event.files.length === 0)) return;

    // Handle file attachments
    const attachments = [];
    if (event.files && event.files.length > 0) {
      for (const file of event.files) {
        const attachment = await this._downloadFile(file);
        if (attachment) attachments.push(attachment);
      }
    }

    const displayText = text || (attachments.length > 0 ? "[Sent " + attachments.length + " file(s)]" : "");
    logger.debug(
      "[Slack] Received: " +
        displayText.substring(0, 50) +
        (attachments.length > 0 ? " + " + attachments.length + " file(s)" : ""),
    );

    // Send to chatroom relay
    if (this.relay) {
      await this.relay.receiveMessage("slack", {
        text: displayText,
        channelId: event.channel,
        messageId: msgId,
        userId: event.user,
        attachments: attachments.length > 0 ? attachments : undefined,
      });
    }
  }

  // Download a file from Slack
  async _downloadFile(file) {
    try {
      if (!file.url_private_download && !file.url_private) return null;
      const url = file.url_private_download || file.url_private;

      const resp = await fetch(url, {
        signal: AbortSignal.timeout(60000),
        headers: { Authorization: "Bearer " + this.botToken },
      });
      const buffer = Buffer.from(await resp.arrayBuffer());

      const mime = file.mimetype || "application/octet-stream";
      const base64 = buffer.toString("base64");

      logger.debug(
        "[Slack] Downloaded file: " + (file.name || "unknown") + " (" + Math.round(buffer.length / 1024) + "KB)",
      );
      return {
        url: "data:" + mime + ";base64," + base64,
        type: mime.startsWith("image") ? "image" : "file",
        mime: mime,
        size: buffer.length,
        filename: file.name || "file",
      };
    } catch (e) {
      console.error("[Slack] File download error:", e.message);
      return null;
    }
  }

  // ========== POLLING MODE (fallback when no app token) ==========

  _startPolling() {
    if (this._pollInterval) return;
    logger.debug("[Slack] Starting polling mode...");

    this._lastTs = String(Date.now() / 1000);

    // [FIX timer-async-callback 2026-11-09] The interval callback was an
    // inline async function — its rejection had NO owner (audit family:
    // unhandledRejection). Sync callback + explicit .catch() gives the
    // rejection an owner; _poll() itself fail-opens via its own try/catch.
    const pollTick = () => {
      this._poll().catch((e) => {
        console.error("[Slack] Poll tick failed:", e?.message || e);
      });
    };
    this._pollInterval = setInterval(pollTick, 4000);

    pollTick();
  }

  async _poll() {
    if (!this.channelId) return;
    // [FIX poll-overlap 2026-11-09] _handleMessageEvent awaits
    // relay.receiveMessage (an LLM round-trip that can outlast this 4s
    // interval). Without a re-entrancy guard, ticks overlap: messages are
    // processed out of order and the _lastTs cursor is written out of order
    // (older ts overwriting newer). Skip while a poll is in flight; the
    // finally below guarantees release on every path.
    if (this._pollRunning) {
      logger.debug("[Slack] Poll skipped — previous poll still in flight");
      return;
    }
    this._pollRunning = true;
    // Capture the owning interval: stop()/restart() swaps or clears
    // _pollInterval — an in-flight poll from the OLD session must abandon
    // its batch instead of processing it after processedMessages was
    // cleared (restart) which would double-process on the new session.
    const intervalAtStart = this._pollInterval;
    try {
      const url = `https://slack.com/api/conversations.history?channel=${this.channelId}&oldest=${this._lastTs}&limit=10`;
      const resp = await fetch(url, {
        signal: AbortSignal.timeout(30000),
        headers: { Authorization: "Bearer " + this.botToken },
      });
      const data = await resp.json();
      if (!data.ok) return;

      if (data.messages && data.messages.length > 0) {
        // Messages come newest-first, reverse for chronological
        const msgs = data.messages.reverse();
        for (const msg of msgs) {
          if (this._pollInterval !== intervalAtStart) {
            logger.debug("[Slack] Poll abandoned — handler stopped/restarted mid-poll");
            return;
          }
          if (msg.user === this.botUserId || msg.bot_id || msg.subtype) continue; // [FIX review/CHATRO-04] subtype guard matches socket-mode path
          this._lastTs = msg.ts;
          await this._handleMessageEvent({ ...msg, type: "message", channel: this.channelId });
        }
      }
    } catch (e) {
      console.error("[Slack] Poll error:", e.message);
    } finally {
      this._pollRunning = false;
    }
  }

  // ========== SENDING ==========

  // Convert markdown to Slack mrkdwn format
  _formatForSlack(text) {
    if (!text) return "";
    return text
      .replace(/\*\*(.*?)\*\*/g, "*$1*") // **bold** → *bold*
      .replace(/__(.*?)__/g, "_$1_") // __italic__ → _italic_
      .replace(/~~(.*?)~~/g, "~$1~") // ~~strike~~ → ~strike~
      // SECURITY NOTE (T2-BC wave-26): ```(\w+)?\n — the optional group wraps a single
      // \w+ and the REQUIRED trailing \n makes the inner run unambiguous, so each start
      // position gets one backtrack pass => LINEAR. Measured 8192..65536 doubling ratio
      // 1.49-1.98, worst 0.217ms @64k on the adversarial no-newline shape. Input is
      // agent-authored outgoing text (_formatForSlack), not attacker-controlled.
      // eslint-disable-next-line security/detect-unsafe-regex
      .replace(/```(\w+)?\n/g, "```\n") // Remove language hints from code blocks
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "<$2|$1>"); // [text](url) → <url|text>
  }

  // Send message to Slack
  async send(message) {
    if (!this.botToken || !this.channelId) return;

    try {
      const formatted = this._formatForSlack(message);

      // Split long messages (Slack limit: 40,000 chars, recommended: 4,000)
      const chunks = this._splitMessage(formatted, 3900);

      for (const chunk of chunks) {
        const resp = await fetch("https://slack.com/api/chat.postMessage", {
          signal: AbortSignal.timeout(30000),
          method: "POST",
          headers: {
            Authorization: "Bearer " + this.botToken,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            channel: this.channelId,
            text: chunk,
            mrkdwn: true,
          }),
        });

        const data = await resp.json();
        if (!data.ok) {
          console.error("[Slack] Send error:", data.error);
          // Rate limited — wait and retry
          if (data.error === "ratelimited") {
            const retryAfter = parseInt(resp.headers?.get("Retry-After") || "2", 10) * 1000 // [FIX review/CHATRO-04] was data.headers — JSON body has no .get(); resp is the Response object;
            await new Promise((r) => setTimeout(r, retryAfter));
            // Retry once
            await fetch("https://slack.com/api/chat.postMessage", {
              signal: AbortSignal.timeout(30000),
              method: "POST",
              headers: { Authorization: "Bearer " + this.botToken, "Content-Type": "application/json" },
              body: JSON.stringify({ channel: this.channelId, text: chunk, mrkdwn: true }),
            });
          }
        }

        // Rate limit: 1 msg/sec per channel
        if (chunks.length > 1) await new Promise((r) => setTimeout(r, 1100));
      }
    } catch (e) {
      console.error("[Slack] Send exception:", e.message);
    }
  }

  // Split message into chunks
  _splitMessage(text, maxLen) {
    if (text.length <= maxLen) return [text];
    const chunks = [];
    let remaining = text;
    while (remaining.length > 0) {
      if (remaining.length <= maxLen) {
        chunks.push(remaining);
        break;
      }
      // Find a good break point (newline or space)
      let breakAt = remaining.lastIndexOf("\n", maxLen);
      if (breakAt < maxLen * 0.5) breakAt = remaining.lastIndexOf(" ", maxLen);
      if (breakAt < maxLen * 0.5) breakAt = maxLen;
      chunks.push(remaining.substring(0, breakAt));
      remaining = remaining.substring(breakAt).trimStart();
    }
    return chunks;
  }

  // ========== CONNECTION MANAGEMENT ==========

  // [W1110-A22] Drop the previous socket: remove its listeners BEFORE closing so a
  // stale "close" handler can never schedule a zombie reconnect, and terminate so a
  // half-open socket stops holding this handler (Class B listener accumulation).
  _detachWs() {
    const ws = this.ws;
    this.ws = null;
    this.connected = false;
    if (!ws) return;
    try {
      ws.removeAllListeners();
    } catch (e) {
      if (global.YOY_DEBUG) console.warn("[catch]", e?.message);
    }
    try {
      if (typeof ws.terminate === "function") ws.terminate();
      else ws.close();
    } catch (e) {
      if (global.YOY_DEBUG) console.warn("[catch]", e?.message);
    }
  }

  _startHeartbeat() {
    this._stopHeartbeat();
    // Ping every 30 seconds to keep connection alive
    this.heartbeatTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === 1) {
        this.ws.ping();
      }
    }, 30000);
    if (this.heartbeatTimer.unref) this.heartbeatTimer.unref(); // [W1110-A22] never pin the event loop
  }

  _stopHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  _scheduleReconnect() {
    if (this.reconnectTimer) return;
    if (!this.initialized) return; // [W1110-A22] stop()/restart() must not resurrect a dead socket
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      console.error("[Slack] Max reconnect attempts reached, giving up");
      return;
    }

    // Exponential backoff: 2s, 4s, 8s, 16s, 32s, max 60s
    const delay = Math.min(2000 * 2 ** this.reconnectAttempts, 60000);
    this.reconnectAttempts++;

    logger.debug("[Slack] Reconnecting in " + delay / 1000 + "s (attempt " + this.reconnectAttempts + ")...");
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this._connectSocketMode();
    }, delay);
    if (this.reconnectTimer.unref) this.reconnectTimer.unref(); // [W1110-A22] never pin the event loop
  }

  // Stop and cleanup
  stop() {
    this._stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this._pollInterval) {
      clearInterval(this._pollInterval);
      this._pollInterval = null;
    }
    this._detachWs(); // [W1110-A22] removes the close listener before closing
    this.connected = false;
    this.initialized = false;
    this.processedMessages.clear();
    logger.debug("[Slack] Stopped and reset");
  }

  // Restart with new config
  restart(config, relay) {
    logger.debug("[Slack] Restarting with new config...");
    this.stop();
    this.relay = relay || this.relay;
    this.init(config, this.relay);
  }
}

module.exports = { SlackHandler };
