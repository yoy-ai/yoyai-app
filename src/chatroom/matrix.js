const logger = require('../runtime/logger.js');
const { isDuplicate } = require("./dedup-window.js");
// ============================================
// YOY Matrix Channel Handler
// Triple-Guard: init guard + message dedup + connection guard
// Uses matrix-bot-sdk (simpler than matrix-js-sdk for bots)
// Falls back to Client-Server REST API if SDK not installed
// ============================================

class MatrixHandler {
  constructor() {
    this.homeserverUrl = null;
    this.accessToken = null;
    this.roomId = null;
    this.relay = null;
    this.initialized = false;
    this.processedMessages = new Set(); // Dedup guard
    this.connected = false;
    this.userId = null; // Our bot's user ID (@bot:matrix.org)
    this.syncToken = null; // For /sync pagination
    this.pollInterval = null;
    this.initialSyncDone = false;
    this._typingInterval = null;
    this._typingRoomId = null;
  }

  // ── Typing indicator ──────────────────────────────────────────────
  // Matrix typing PUT: { typing: true, timeout: 30000 } — refresh every 25s

  async sendTyping(roomId, isTyping) {
    if (!this.accessToken || !this.userId || !roomId) return;
    try {
      const url = `${this.homeserverUrl}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/typing/${encodeURIComponent(this.userId)}`;
      await fetch(url, {
        signal: AbortSignal.timeout(10000),
        method: "PUT",
        headers: {
          Authorization: "Bearer " + this.accessToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(isTyping ? { typing: true, timeout: 30000 } : { typing: false }),
      });
    } catch (e) {
      /* non-fatal */
    }
  }

  _startTyping(roomId) {
    this._stopTyping();
    this._typingRoomId = roomId;
    this.sendTyping(roomId, true);
    this._typingInterval = setInterval(() => this.sendTyping(roomId, true), 25000);
  }

  _stopTyping() {
    if (this._typingInterval) {
      clearInterval(this._typingInterval);
      this._typingInterval = null;
    }
    if (this._typingRoomId) {
      this.sendTyping(this._typingRoomId, false);
      this._typingRoomId = null;
    }
  }

  // Initialize with config and chatroom relay
  init(config, relay) {
    if (this.initialized) {
      logger.debug("[Matrix] Already initialized, skipping duplicate init");
      return;
    }

    const matrixConfig = config.channels?.matrix || config.channel?.matrix;

    if (!matrixConfig?.enabled || !matrixConfig.accessToken) {
      logger.debug("[Matrix] Not configured or disabled");
      return;
    }

    this.homeserverUrl = (matrixConfig.homeserverUrl || "https://matrix.org").replace(/\/$/, "");
    this.accessToken = matrixConfig.accessToken;
    this.roomId = matrixConfig.roomId || null;
    this.relay = relay;
    this.initialized = true;

    logger.debug("[Matrix] Initialized with homeserver: " + this.homeserverUrl);

    // Get bot identity then start syncing
    this._getWhoAmI().then(() => {
      this._autoJoinRooms();
      this._startSync();
    });
  }

  // Get our bot's user ID
  async _getWhoAmI() {
    try {
      const resp = await fetch(this.homeserverUrl + "/_matrix/client/v3/account/whoami", {
        signal: AbortSignal.timeout(15000),
        headers: { Authorization: "Bearer " + this.accessToken },
      });
      const data = await resp.json();
      if (data.user_id) {
        this.userId = data.user_id;
        logger.debug("[Matrix] Bot user: " + this.userId);
      }
    } catch (e) {
      console.error("[Matrix] WhoAmI error:", e.message);
    }
  }

  // Auto-join rooms when invited
  async _autoJoinRooms() {
    try {
      const resp = await fetch(
        this.homeserverUrl + '/_matrix/client/v3/sync?timeout=0&filter={"room":{"timeline":{"limit":0}}}',
        {
          signal: AbortSignal.timeout(15000),
          headers: { Authorization: "Bearer " + this.accessToken },
        },
      );
      const data = await resp.json();

      // Join any rooms we've been invited to
      const invites = data.rooms?.invite || {};
      for (const roomId of Object.keys(invites)) {
        logger.debug("[Matrix] Auto-joining room: " + roomId);
        await fetch(this.homeserverUrl + "/_matrix/client/v3/rooms/" + encodeURIComponent(roomId) + "/join", {
          signal: AbortSignal.timeout(15000),
          method: "POST",
          headers: { Authorization: "Bearer " + this.accessToken, "Content-Type": "application/json" },
          body: "{}",
        });

        // Auto-capture first room as our channel
        if (!this.roomId) {
          this.roomId = roomId;
          logger.debug("[Matrix] Auto-captured room: " + this.roomId);
        }
      }

      // Store sync token to avoid replaying history
      if (data.next_batch) {
        this.syncToken = data.next_batch;
        this.initialSyncDone = true;
      }
    } catch (e) {
      console.error("[Matrix] Auto-join error:", e.message);
    }
  }

  // Start long-polling sync
  _startSync() {
    if (this.pollInterval) return;
    logger.debug("[Matrix] Starting sync...");

    this.pollInterval = setInterval(async () => {
      // Rejection guard: an unhandled rejection from an async timer callback is an
      // unhandledRejection in the Electron main process — a process-crash class.
      // _sync() already has try/catch/finally; this guards future refactors and
      // any throw outside that block (e.g. missing transport).
      try {
        await this._sync();
      } catch (e) {
        logger.warn("[Matrix] sync tick failed: " + ((e && e.message) || e));
      }
    }, 3000);
    // App-lifetime poll: unref so a live 3s interval can never hold the main
    // process open on quit. stop() still clears it explicitly on teardown.
    if (this.pollInterval && typeof this.pollInterval.unref === "function") {
      this.pollInterval.unref();
    }

    // Initial sync with filter to skip history
    this._sync();
  }

  // Sync once — uses /sync endpoint with long-polling
  async _sync() {
    if (this._syncing) return; // overlap guard: 3s timer vs 10-15s long-poll
    this._syncing = true;
    try {
      let url = this.homeserverUrl + "/_matrix/client/v3/sync?timeout=10000";

      // Use filter to limit initial sync (prevent history flood)
      if (!this.initialSyncDone) {
        url += '&filter={"room":{"timeline":{"limit":0}}}';
      }

      if (this.syncToken) {
        url += "&since=" + this.syncToken;
      }

      const controller = new AbortController();
      // Bind the abort timer and release it on EVERY path: it used to be
      // clearTimeout'd only on the happy path, so a fetch throw left the 15s
      // timer armed — it later aborted an already-settled request and held the
      // event loop open. unref keeps it from pinning the process on quit.
      const abortTimer = setTimeout(() => controller.abort(), 15000);
      if (abortTimer && typeof abortTimer.unref === "function") abortTimer.unref();

      let resp;
      try {
        resp = await fetch(url, {
          headers: { Authorization: "Bearer " + this.accessToken },
          signal: controller.signal,
        });
      } finally {
        clearTimeout(abortTimer);
      }

      const data = await resp.json();

      if (data.errcode) {
        console.error("[Matrix] Sync error:", data.errcode, data.error);
        if (data.errcode === "M_UNKNOWN_TOKEN") {
          console.error("[Matrix] Access token invalid — stopping");
          this.stop();
        }
        return;
      }

      // Update sync token
      if (data.next_batch) {
        this.syncToken = data.next_batch;
        this.initialSyncDone = true;
        this.connected = true;
      }

      // Process joined room events
      const rooms = data.rooms?.join || {};
      for (const [roomId, roomData] of Object.entries(rooms)) {
        const events = roomData.timeline?.events || [];
        for (const event of events) {
          await this._handleEvent(roomId, event);
        }
      }

      // Handle invites
      const invites = data.rooms?.invite || {};
      for (const roomId of Object.keys(invites)) {
        logger.debug("[Matrix] Invited to room: " + roomId + ", auto-joining...");
        await fetch(this.homeserverUrl + "/_matrix/client/v3/rooms/" + encodeURIComponent(roomId) + "/join", {
          signal: AbortSignal.timeout(15000),
          method: "POST",
          headers: { Authorization: "Bearer " + this.accessToken, "Content-Type": "application/json" },
          body: "{}",
        });
        if (!this.roomId) this.roomId = roomId;
      }
    } catch (e) {
      if (e.name !== "AbortError") {
        console.error("[Matrix] Sync error:", e.message);
      }
    } finally {
      this._syncing = false;
    }
  }

  // Handle a timeline event
  async _handleEvent(roomId, event) {
    // Only handle messages
    if (event.type !== "m.room.message") return;

    // Ignore our own messages
    if (event.sender === this.userId) return;

    // DEDUP
    const msgId = event.event_id;
    // DEDUP (window owner: dedup-window.js)
    if (!msgId || isDuplicate(this, msgId)) return;

    // Skip old messages (before our connection time)
    // event.origin_server_ts is in ms
    const msgAge = Date.now() - (event.origin_server_ts || 0);
    if (msgAge > 60000) return; // Skip messages older than 60 seconds

    const content = event.content || {};
    const msgtype = content.msgtype || "";

    let text = "";
    const attachments = [];

    if (msgtype === "m.text") {
      text = content.body || "";
    } else if (msgtype === "m.image" || msgtype === "m.file" || msgtype === "m.audio" || msgtype === "m.video") {
      // Download media
      const attachment = await this._downloadMedia(content);
      if (attachment) attachments.push(attachment);
      text = content.body || "[Sent " + msgtype.replace("m.", "") + "]";
    } else if (msgtype === "m.notice") {
      // Bot notices — skip to avoid loops
      return;
    }

    if (!text && attachments.length === 0) return;

    // Auto-capture room ID
    if (!this.roomId) {
      this.roomId = roomId;
      logger.debug("[Matrix] Auto-captured room: " + this.roomId);
    }

    logger.debug("[Matrix] Received from " + event.sender + ": " + text.substring(0, 50));

    // Show typing indicator while AI processes
    this._startTyping(roomId);

    if (this.relay) {
      await this.relay.receiveMessage("matrix", {
        text: text,
        roomId: roomId,
        messageId: msgId,
        userId: event.sender,
        attachments: attachments.length > 0 ? attachments : undefined,
      });
    }
  }

  // Download media from Matrix (mxc:// URL)
  async _downloadMedia(content) {
    try {
      const mxcUrl = content.url;
      if (!mxcUrl?.startsWith("mxc://")) return null;

      // Convert mxc://server/mediaId to download URL
      const parts = mxcUrl.replace("mxc://", "").split("/");
      const serverName = parts[0];
      const mediaId = parts[1];
      const httpUrl = this.homeserverUrl + "/_matrix/media/v3/download/" + serverName + "/" + mediaId;

      const resp = await fetch(httpUrl, {
        signal: AbortSignal.timeout(30000),
        headers: { Authorization: "Bearer " + this.accessToken },
      });
      const buffer = Buffer.from(await resp.arrayBuffer());

      const mime = content.info?.mimetype || "application/octet-stream";
      const base64 = buffer.toString("base64");

      logger.debug(
        "[Matrix] Downloaded media: " + (content.body || "file") + " (" + Math.round(buffer.length / 1024) + "KB)",
      );
      return {
        url: "data:" + mime + ";base64," + base64,
        type: mime.startsWith("image") ? "image" : "file",
        mime: mime,
        size: buffer.length,
        filename: content.body || "file",
      };
    } catch (e) {
      console.error("[Matrix] Media download error:", e.message);
      return null;
    }
  }

  // ========== SENDING ==========

  // Convert markdown to Matrix HTML
  _formatForMatrix(text) {
    if (!text) return { plain: "", html: "" };
    const html = text
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>")
      .replace(/\*(.*?)\*/g, "<em>$1</em>")
      .replace(/~~(.*?)~~/g, "<del>$1</del>")
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\n/g, "<br>");
    return { plain: text, html: html };
  }

  // Send message to Matrix
  async send(message) {
    this._stopTyping(); // stop typing indicator before sending response
    if (!this.accessToken || !this.roomId) return;

    try {
      const { plain, html } = this._formatForMatrix(message);
      const txnId = "m" + Date.now() + "." + Math.random().toString(36).substr(2, 8);

      const body = {
        msgtype: "m.text",
        body: plain,
      };

      // Add HTML formatting if different from plain
      if (html !== plain.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>")) {
        body.format = "org.matrix.custom.html";
        body.formatted_body = html;
      }

      const url =
        this.homeserverUrl +
        "/_matrix/client/v3/rooms/" +
        encodeURIComponent(this.roomId) +
        "/send/m.room.message/" +
        txnId;

      const resp = await fetch(url, {
        signal: AbortSignal.timeout(30000),
        method: "PUT",
        headers: {
          Authorization: "Bearer " + this.accessToken,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });

      const data = await resp.json();
      if (data.errcode) {
        console.error("[Matrix] Send error:", data.errcode, data.error);
        if (data.errcode === "M_LIMIT_EXCEEDED") {
          const wait = data.retry_after_ms || 2000;
          await new Promise((r) => setTimeout(r, wait));
          // Retry once
          await fetch(url + ".retry", {
            signal: AbortSignal.timeout(30000),
            method: "PUT",
            headers: { Authorization: "Bearer " + this.accessToken, "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
        }
      }
    } catch (e) {
      console.error("[Matrix] Send exception:", e.message);
    }
  }

  // Stop and cleanup
  stop() {
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
    }
    this.connected = false;
    this.initialized = false;
    this.processedMessages.clear();
    this.syncToken = null;
    this.initialSyncDone = false;
    logger.debug("[Matrix] Stopped and reset");
  }

  // Restart with new config
  restart(config, relay) {
    logger.debug("[Matrix] Restarting with new config...");
    this.stop();
    this.relay = relay || this.relay;
    this.init(config, this.relay);
  }
}

module.exports = { MatrixHandler };
