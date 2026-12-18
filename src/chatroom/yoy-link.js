/**
 * YOY Chat Link — Desktop Handler (Option 2: 1 Token Per Device)
 *
 * Architecture:
 *  - Each registered device gets its own unique relay room token
 *  - Desktop opens 1 WebSocket per device (up to 5)
 *  - All messages route to the same AI engine (one shared chatroom)
 *  - AI responses are broadcast to ALL device rooms simultaneously
 *  - Sender's message is forwarded to ALL OTHER device rooms (true group chat)
 *  - Each device is fully isolated — unauthorised phones cannot receive any messages
 *
 * Integration: Plugs into the existing chatroom relay system via relay.receiveMessage().
 */

const crypto = require("crypto");
const path = require("path");
const logger = require('../runtime/logger.js');
const { writeFileAtomicSync } = require("../runtime/util/atomic-write");
const { applyYoyLinkDeviceMethods } = require('./yoy-link-device-methods.js'); // AME C32 device+topic split
const { applyYoyLinkMediaMethods } = require('./yoy-link-media-methods.js'); // W290 phone media+ack (extracted 2026-10-29)
const { applyYoyLinkRegistrationGate } = require('./yoy-link-registration-gate.js'); // W297 unregistered-room data gate
const { deliverConfirmed } = require('./yoy-link-delivery.js'); // R5 2026-10-24 confirmed delivery
const { OutputDeliveryRegistry } = require('./output-delivery-registry.js'); // [W306]
const { YoyLinkRoomHealth } = require('./yoy-link-room-health.js'); // [#1249] stale-room circuit breaker
const RoomToken = require('./yoy-link-room-token.js'); // [W310 u2]
const { YOYLinkHandlerParts } = require("./yoy-link-parts.js"); // [AME b1] device+history carve (byte-verbatim)
// One owner for bounded, non-throwing swallow reports at module scope.
// console.warn?.() is an OPTIONAL call on purpose: if the sink itself is what broke
// (EPIPE on a detached stdout), the optional call degrades to a no-op instead of
// throwing a fresh error inside the catch. Guarding the sink with try/catch would
// recreate the very silent catch this exists to remove (see src/runtime/once-log.js).
const _briefErr = (e) => String((e && e.message) || e || "").slice(0, 80);
const _swallowAt = (site, e) => console.warn?.(`[YOY Link][swallow] ${site}: ${_briefErr(e)}`);

// [FIX 2026-09-15] getPath was undeclared in the constructor → threw.
let getPath;
try { getPath = require("../runtime/paths").getPath; } catch (e) { _swallowAt("paths.getPath", e); getPath = () => "."; }

// Use ws package (Electron 28 / Node 18)
// ws v8+ exports { WebSocket, WebSocketServer } — not the class directly. Handle both v7 and v8+.
let WebSocket;
try {
  const _ws = require("ws");
  WebSocket = _ws.WebSocket || _ws;
} catch (e) {
  _swallowAt("ws.require", e);
  WebSocket = globalThis.WebSocket;
}

const HISTORY_PUSH_LIMIT = 100; // Messages pushed to phone on connect — increased for full sync across devices
const HISTORY_DESKTOP_LIMIT = 100; // Rolling desktop history buffer
const MAX_DEVICES = 5;
const INVITE_TTL_MS = 15 * 60 * 1000; // 15 minutes — enough time to scan, install, connect

// [AME A132] Module-scope (NOT per-instance / per-call) failure counter for phone
// stream flushes. A flapping phone socket must not reset the count on every turn and
// re-spam the warning. Name carries "Failures" so audit-silent-catch treats the catch
// that bumps it as SURFACED rather than silent.
let streamFlushSendFailures = 0;

// Test seam — lets a pin test read the counter without needing a module reset.
function __getStreamFlushSendFailures() { return streamFlushSendFailures; }

/**
 * Record one failed phone stream-flush send. Warns exactly ONCE per process, then
 * counts only. Shared by BOTH the head-file loop and the W297 registration-gate
 * clone (the gate REPLACES _flushStreamBuf at module load, so that clone is the live
 * path — fixing only the head file would have fixed dead code).
 */
function recordStreamFlushFailure(alreadyCounted) {
  if (!alreadyCounted) streamFlushSendFailures++;
  if (streamFlushSendFailures === 1) {
    logger.warn(
      "[YOY Link] phone stream flush FAILED — a device marked OPEN could not " +
      "accept a stream frame. That phone misses partial output for this session " +
      "(final message delivery is still tracked by the W306 delivery registry). " +
      "Streaming to that device is degraded; further failures are counted only.",
    );
  }
}

// ── Safe console wrapper — prevents EPIPE from crashing the bridge ──────────
// When stdout/stderr pipe is broken (headless Electron, detached process),
// console.log/error can throw EPIPE which cascades into uncaughtException.
// noteSwallowed is the ONE owner for every intentionally-silenced error here.
// It is in-memory only (no I/O) so it is safe inside the EPIPE guard below —
// writing to a log from that guard would re-enter the broken pipe itself.
const _swallowed = { count: 0, last: "" };
function noteSwallowed(site, e) { _swallowed.count++; _swallowed.last = (site + ": " + ((e && e.message) || e || "")).slice(0, 200); return _swallowed.last; }
// 3 spellings of the legacy history path + 3 identical EPIPE catches -> owners.
const legacyHistoryPath = () => path.join(process.env.APPDATA || process.env.HOME, "yoyai", "link-history.json");
const _safeLog = {};
for (const [name, write] of [["log", (...a) => logger.debug(...a)], ["error", (...a) => console.error(...a)], ["warn", (...a) => console.warn(...a)]]) {
  _safeLog[name] = (...args) => { try { write(...args); } catch (e) { noteSwallowed("epipe_console", e); } };
}

class YOYLinkHandler {
  constructor() {
    // Core references
    this.relay = null;
    this.initialized = false;
    this.configPath = null;
    this._deliveryRegistry = null; // [W306]
    this._roomHealth = new YoyLinkRoomHealth(); // [#1249]
    this.onStatusChange = null;

    // Multi-device sessions
    // Map<token, { ws, connected, phonesOnline, pingTimer, reconnectTimer, reconnectDelay, deviceId }>
    this.deviceSessions = new Map();

    // Device registry — persisted to yoy-link.json
    // [{ id, token, inviteCode, deviceName, platform, location, firstSeen, lastSeen }]
    this.registeredDevices = [];

    // Pending single-use invites — [{ code, deviceToken, expiresAt }]
    this.pendingInvites = [];

    // Per-device multimodal state (isolated so Wife's image ≠ Boss's image)
    // Map<deviceId, { currentSessionFile, sessionFileTimestamp, sessionFileUsed,
    //                  phoneImageCache, lastPhoneActivityAt }>
    this._deviceSessionState = new Map();

    // Echo protection: text → timestamp (prevents relay echo loop)
    this.recentlySentTexts = new Map();

    // [W1 2026-09-20 TOPICS-BRIDGE] Phone-side active topic awareness.
    // Tracks what topic the phone is viewing so control replies are scoped correctly.
    this.phoneActiveTopicId = null;

    // Rolling chat history (shared across all devices — single AI conversation)
    this._chatHistory = [];
    this._historySyncedTs = 0;
    this._historyPath = null;
    this._historySaveTimer = null;

    // Relay URLs
    this.relayUrl = "wss://relay.yoyai.io/ws";
    this.relayUrlDev = "ws://localhost:3848/ws";
  }

  // ── Initialisation ───────────────────────────────────────────────────────

  /**
   * Initialize with config and chatroom relay.
   * Reconnects all saved device sessions automatically.
   */
  init(config, relay, options = {}) {
    if (this.initialized) {
      logger.debug("[YOY Link] Already initialized");
      return;
    }

    this.relay = relay;

    // [W329 2026-11-06] Screen-off resilience (see main.js W329 note):
    //  - prevent-app-suspension stops macOS App Nap suspending this process
    //    while the display sleeps (which stalled WS ping timers -> phone red).
    //  - powerMonitor resume -> immediately re-kick every device session on
    //    wake so phones reconnect in seconds instead of waiting for the
    //    reconnect backoff tick (cap 30s).
    try {
      const { powerSaveBlocker, powerMonitor } = require("electron");
      if (powerSaveBlocker && typeof powerSaveBlocker.start === "function" && !global.__yoyLinkPsbStarted) {
        global.__yoyLinkPsbStarted = true;
        powerSaveBlocker.start("prevent-app-suspension");
        _safeLog.log("[YOY Link][W329] powerSaveBlocker prevent-app-suspension STARTED");
      }
      if (powerMonitor && typeof powerMonitor.on === "function" && !global.__yoyLinkPmBound) {
        global.__yoyLinkPmBound = true;
        powerMonitor.on("resume", () => {
          try {
            let kicked = 0;
            for (const dev of (this.registeredDevices || [])) {
              try {
                const s = this.deviceSessions && this.deviceSessions.get(dev.token);
                if (s && s.ws && s.ws.readyState === 1) continue;
                this._connectDeviceSession(dev.token, dev);
                kicked++;
              } catch (e) { _safeLog.warn("[YOY Link][swallow] " + noteSwallowed("resume.rekick", e)); }
            }
            _safeLog.log("[YOY Link][W329] resume -> re-kicked " + kicked + " device session(s)");
          } catch (e) { _safeLog.error("[YOY Link][W329] resume re-kick failed: " + (e && e.message)); }
        });
        _safeLog.log("[YOY Link][W329] powerMonitor resume handler BOUND");
      }
    } catch (e) { _safeLog.warn("[YOY Link][W329] electron power APIs unavailable: " + (e && e.message)); }
    this.configPath = options.configPath || getPath("yoyLink", require("../runtime/paths").getDataDir());
    // [W306] registry persists failures to delivery-failed.json.
    this._ensureDeliveryRegistry();
    // [FIX C1 2026-09-17] History path was GLOBAL (~/yoyai/link-history.json) — every
    // agent instance on this machine shared one phone-history file → cross-agent
    // conversation leak (Eric's chats appeared on phone connected to Brian).
    // Now per-agent: derived from configPath dir (per-instance data dir).
    try {
      const _cfgDir = this.configPath ? path.dirname(this.configPath) : null;
      if (_cfgDir) {
        boundary.mkdir(_cfgDir, { recursive: true });
        this._historyPath = path.join(_cfgDir, "yoy-link-history.json");
      } else {
        this._historyPath = legacyHistoryPath();
      }
    } catch (_e) {
      _swallowAt("history.path", _e);
      this._historyPath = legacyHistoryPath();
    }
    this.onStatusChange = options.onStatusChange || null;

    // Restore persisted chat history (survives desktop restarts)
    // [FIX C1b 2026-09-17] One-time migration: if per-agent history is empty but the
    // legacy GLOBAL file has content, adopt it (only when this agent has no history yet).
    try {
      if (this._historyPath && !boundary.exists(this._historyPath)) {
        const _legacy = legacyHistoryPath();
        if (boundary.exists(_legacy)) {
          const parsed = JSON.parse(boundary.read(_legacy, "utf8"));
          if (Array.isArray(parsed) && parsed.length) {
            writeFileAtomicSync(this._historyPath, JSON.stringify(parsed)); /* atomic [ame port 2026-11-01] */
            logger.debug(`[YOY Link] Migrated legacy global history (${parsed.length} msgs) → ${this._historyPath}`);
          }
        }
      }
    } catch (_e) { _safeLog.warn("[YOY Link][swallow] " + noteSwallowed("history.migrate", _e)); }
    this._loadHistoryFromDisk();

    // Load all registered devices from disk
    this._loadToken();

    // [W324 2026-11-06] Runtime stale-prune timer — the 30d prune inside
    // _loadToken() only fired once at load; a long-lived app never pruned
    // again, so stale entries kept eating the MAX_DEVICES quota mid-session
    // (Boss hit "max device" 2026-11-06 with Apr-02 entries still around).
    this._startStalePruneTimer();

    this.initialized = true;

    // Connect WS for every registered device room
    if (this.registeredDevices.length > 0) {
      for (const device of this.registeredDevices) {
        this._connectDeviceSession(device.token, device.id);
      }
      logger.debug(`[YOY Link] Initialized — reconnecting ${this.registeredDevices.length} device session(s)`);
    } else {
      logger.debug("[YOY Link] Initialized — no registered devices yet");
    }

    // Also connect WS for pending invite rooms (phone may scan before desktop reconnects)
    const now = Date.now();
    for (const invite of this.pendingInvites.filter((i) => i.expiresAt > now)) {
      if (!this.deviceSessions.has(invite.deviceToken)) {
        this._connectDeviceSession(invite.deviceToken, null);
      }
    }
  }

  // ── Public API ───────────────────────────────────────────────────────────

  /**
   * Base chat URL — kept for backward compatibility.
   * BOSS DIRECTIVE (architectural review 2026-09-18): bare https://chat.yoyai.io/
   * must NEVER be generated as a scannable link. A fresh device opening the bare
   * URL has no room token, no invite code — it dead-ends at the same gate forever.
   * All scannable/copyable links must come from generateDeviceInvite() (full
   * room+invite+exp URL). If no invite is active, the device-list UI is the truth.
   */
  getChatLink() {
    return "https://chat.yoyai.io/";
  }

  /**
   * Returns first registered device token (backward compat with callers expecting a token).
   */
  getToken() {
    return this.registeredDevices.length > 0 ? this.registeredDevices[0].token : null;
  }

  /**
   * Reset all devices. Disconnects all sessions. User must re-add each device.
   */
  regenerateToken() {
    // Close all device sessions
    for (const token of [...this.deviceSessions.keys()]) {
      this._closeDeviceSession(token);
    }
    this.deviceSessions.clear();
    this.registeredDevices = [];
    this.pendingInvites = [];
    this._deviceSessionState.clear();
    this._saveToken();
    logger.debug("[YOY Link] All devices reset — users must re-scan QR codes");
    this._emitStatus("reset");
    return this.getChatLink();
  }

  /**
   * Aggregate status across all device sessions.
   */
  getStatus() {
    let phonesOnline = 0;
    let connected = false;
    for (const session of this.deviceSessions.values()) {
      if (session.connected) connected = true;
      phonesOnline += session.phonesOnline || 0;
    }
    return {
      initialized: this.initialized,
      connected,
      phonesOnline,
      chatLink: this.getChatLink(),
      connectedDevices: this.getRegisteredDevices(),
      totalSessions: this.deviceSessions.size,
    };
  }

  // [W306] build delivery registry once configPath known (idempotent).
  _ensureDeliveryRegistry() {
    if (this._deliveryRegistry) return;
    const _dir = this.configPath ? path.dirname(this.configPath) : getPath("yoyLink", require("../runtime/paths").getDataDir());
    this._deliveryRegistry = new OutputDeliveryRegistry({ persistPath: _dir ? path.join(_dir, "delivery-failed.json") : null,
      onDeliveryFailed: (s) => logger.warn(`[YOY Link] DELIVERY_FAILED (W306) — "${s.preview}" missed room(s): ${s.channels.filter((c) => !c.ok).map((c) => c.channel).join(", ") || "unknown"}`),
    });
  }

  /**
   * Broadcast message to ALL registered device rooms.
   * options.excludeToken — skip this token (used to avoid echoing back to sender)
   * options.targetToken  — send to only this one token
   */
  async send(message, media, options = {}) {
    const targets = this._resolveSendTargets(options);
    if (targets.length === 0) return false;

    const dedupeKey = (message || "").substring(0, 120);
    if (this._isDuplicateSend(dedupeKey)) return false;
    this._rememberSent(dedupeKey, message);

    const bodyStr = JSON.stringify(this._sendPayload(message, media));
    const ledger = this._beginDeliveryLedger(targets, message);

    let anySuccess = false;
    for (const token of targets) {
      if (await this._deliverToTarget(token, { message, media, bodyStr, mark: ledger.mark })) anySuccess = true;
    }

    this._finalizeDeliveryLedger(ledger.rid);
    return anySuccess;
  }

  /**
   * Target owner: room list -> W298 registration gate -> [#1249] dead-room filter.
   * W298 (D20-h follow-up, 2026-11-01): a room that never paired must not receive
   * AI output. deviceSessions is keyed by ROOM TOKEN and contains rooms minted by
   * an invite that may never have been scanned — anyone holding a leaked invite
   * URL could sit in that room and read every reply. W297 gated history/settings/
   * topics; the actual conversation content leaves through send(), so it needs the
   * same gate. Registration state is the only trustworthy key (the token is not).
   * allowUnregistered is an explicit escape hatch for pairing-time control frames.
   */
  _resolveSendTargets(options = {}) {
    if (this.deviceSessions.size === 0) return [];
    const targets = options.targetToken
      ? [options.targetToken]
      : [...this.deviceSessions.keys()].filter((t) => t !== options.excludeToken);
    const registered = !options.allowUnregistered && typeof this._isRegisteredRoom === "function"
      ? targets.filter((t) => this._isRegisteredRoom(t))
      : targets;
    return this._liveSendTargets(registered);
  }

  /**
   * [#1249] Dead-room circuit: a room marked dead by N consecutive confirmed
   * delivery failures gets NO further output (the phone is gone — every send
   * would just burn a W306 DELIVERY_FAILED line, like the 1890-failure terrazzo
   * storm). Room re-opens automatically when a phone reconnects (markReconnected).
   */
  _liveSendTargets(targets) {
    if (!this._roomHealth) return targets;
    const live = targets.filter((t) => !this._roomHealth.isDead(t));
    if (live.length < targets.length) {
      logger.debug(`[YOY Link] [#1249] Skipped ${targets.length - live.length} dead room(s) — output paused until phone reconnect.`);
    }
    return live;
  }

  /**
   * Duplicate outgoing send guard — prevents same AI response being delivered twice
   * (can happen when SDK agent path + broadcastToDesktop both call send() for same response)
   */
  _isDuplicateSend(dedupeKey) {
    if (!dedupeKey || !this.recentlySentTexts.has(dedupeKey)) return false;
    const age = Date.now() - (this.recentlySentTexts.get(dedupeKey) || 0);
    if (age >= 5000) return false;
    logger.debug(`[YOY Link] Duplicate outgoing send suppressed (${age}ms ago): "${dedupeKey.substring(0, 40)}..."`);
    return true;
  }

  /** Echo protection: track sent text for 5s (also covers incoming echo suppression at line 864) */
  _rememberSent(dedupeKey, message) {
    if (!message) return;
    this.recentlySentTexts.set(dedupeKey, Date.now());
    const cutoff = Date.now() - 5000;
    for (const [text, ts] of this.recentlySentTexts) {
      if (ts < cutoff) this.recentlySentTexts.delete(text);
    }
  }

  /** Wire payload for the relay: text always present, media only when supplied. */
  _sendPayload(message, media) {
    const payload = { text: message };
    if (media) payload.media = media;
    return payload;
  }

  /** [W306] per-room delivery ledger — relay sent:0 ≠ success. 唔准扮成功. */
  _beginDeliveryLedger(targets, message) {
    this._ensureDeliveryRegistry();
    const rid = this._deliveryRegistry
      ? this._deliveryRegistry.begin({ kind: "output", preview: (message || "").slice(0, 60), channels: targets.map((t) => t.substring(0, 8)) })
      : null;
    return { rid, mark: (token, ok, detail) => this._recordRoomDelivery(rid, token, ok, detail) };
  }

  /**
   * Mark one room outcome, and feed the [#1249] room-level circuit breaker.
   * Per-output ledger (W306) alone cannot stop a stale room from accepting work.
   */
  _recordRoomDelivery(rid, token, ok, detail) {
    if (rid && this._deliveryRegistry) this._deliveryRegistry.mark(rid, token.substring(0, 8), ok, detail);
    if (!this._roomHealth) return;
    const health = this._roomHealth.recordDelivery(token, ok, detail);
    if (health.changed && health.dead) {
      logger.warn(`[YOY Link] [#1249] Room ${token.substring(0, 8)} marked DEAD after ${health.failures} consecutive delivery failures (last: ${health.detail}) — output to it is paused until a phone reconnects.`);
    }
  }

  /** One room: HTTP first, WS fallback on failure. Returns whether this room got it. */
  async _deliverToTarget(token, { message, media, bodyStr, mark }) {
    try {
      const data = await this._sendOverHttp(token, bodyStr);
      const sent = data.sent || 0;
      if (sent > 0) {
        // P2-1: Notify renderer of delivery for read receipt
        this._emitToRenderer("message-delivered", { token: token.substring(0, 8), sent: data.sent });
      }
      // [W306] relay sent:0 on HTTP 200 IS a failure (R5).
      mark(token, sent > 0, sent > 0 ? "sent=" + data.sent : "relay sent:0 (no phone in room)");
      logger.debug(`[YOY Link] HTTP send → ${token.substring(0, 6)}... → ${sent} phone(s)`);
      return sent > 0;
    } catch (e) {
      console.error(`[YOY Link] HTTP send error (${token.substring(0, 6)}...):`, e.message);
      return this._fallbackOverWs(token, { message, media, mark, error: e });
    }
  }

  /**
   * [W295/P3-2] size-adaptive timeout: a 2MB inline base64 body is ~2.7MB JSON and
   * routinely exceeds 5s — the timeout cascaded into the media-stripping WS fallback
   * or total loss. 12ms/KB, floor 5s, cap 30s.
   * [B1-FIX-3 2026-11-02] Transient-only retry with exponential backoff. main.log
   * showed 9x "aborted due to timeout" + 2x "fetch failed" with ZERO retries, so a
   * single network blip silently dropped the message. Retry only what can heal:
   * timeouts / network errors / 5xx. Never retry 4xx or sent:0 (real conditions).
   */
  async _sendOverHttp(token, bodyStr) {
    const timeoutMs = Math.min(30000, Math.max(5000, Math.ceil(bodyStr.length / 1024) * 12));
    let data = null;
    let lastErr = null;
    for (let att = 1; att <= 3; att++) {
      try {
        const resp = await fetch(`https://relay.yoyai.io/api/send/${token}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: bodyStr,
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (resp.status >= 500 && att < 3) {
          lastErr = new Error(`HTTP ${resp.status}`);
          logger.warn(`[YOY Link] HTTP send ${resp.status} (attempt ${att}/3) — retrying`);
          await new Promise((r) => setTimeout(r, 400 * Math.pow(3, att - 1)));
          continue;
        }
        data = await resp.json();
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        const msg = String((e && e.message) || e);
        if (!/timeout|abort|fetch failed|network|ECONN|socket hang up/i.test(msg) || att >= 3) break;
        logger.warn(`[YOY Link] HTTP send transient error (attempt ${att}/3): ${msg} — retrying`);
        await new Promise((r) => setTimeout(r, 400 * Math.pow(3, att - 1)));
      }
    }
    if (lastErr) throw lastErr;
    return data;
  }

  /**
   * [W295/P3-1] media must survive the HTTP→WS fallback — it was previously dropped
   * here, producing the empty text frames (W275/W278: keys=[type,from,text,timestamp,id],
   * no media) and silently lost desktop→phone documents.
   */
  _fallbackOverWs(token, { message, media, mark, error }) {
    const session = this.deviceSessions.get(token);
    if (!(session?.ws && session.ws.readyState === WebSocket.OPEN)) {
      mark(token, false, "http error + no ws fallback: " + (error && error.message ? error.message : "unknown"));
      return false;
    }
    try {
      session.ws.send(JSON.stringify(this._wsFallbackFrame(message, media)));
      mark(token, true, "ws-fallback sent");
      return true;
    } catch (e2) {
      _swallowAt("ws.fallback", e2);
      mark(token, false, "ws-fallback error: " + (e2 && e2.message ? e2.message : "unknown"));
      return false;
    }
  }

  /** relay rejects WS frames >500KB — degrade to a metadata chip instead. */
  _wsFallbackFrame(message, media) {
    let fbMedia = media || null;
    if (fbMedia && fbMedia.data) {
      const fbJson = JSON.stringify({ text: message || "", media: fbMedia });
      if (fbJson.length > 480 * 1024) fbMedia = Object.assign({}, fbMedia, { data: undefined, tooLarge: true });
    }
    const payload = {
      type: "message",
      text: message,
      timestamp: Date.now(),
      id: "msg_" + Date.now(),
      from: "desktop",
    };
    if (fbMedia) payload.media = fbMedia;
    return payload;
  }

  /** [W306] finalize → DELIVERY_FAILED persists + notifies (per-room ✗). */
  _finalizeDeliveryLedger(rid) {
    if (!rid || !this._deliveryRegistry) return;
    const sum = this._deliveryRegistry.finalize(rid);
    if (!sum || sum.allOk) return;
    logger.warn(`[YOY Link] DELIVERY_FAILED (W306) — output "${sum.preview}" did NOT reach room(s): ${sum.channels.filter((c) => !c.ok).map((c) => c.channel).join(", ") || "unknown"}`);
    this._emitToRenderer("delivery-failed", { rid: sum.rid, preview: sum.preview, channels: sum.channels });
  }

  /**
   * Track a message in the rolling history buffer.
   * Called by relay.js on every user/assistant message so phone history is complete.
   * role: 'user' | 'assistant'
   * topicId (optional) — stamp a specific topic; falls back to desktop active
   */
  trackMessage(role, text, media, topicId) {
    this._addToHistory(role, text, media, topicId);
  }

  /**
   * Send typing indicator to ALL device rooms.
   */
  sendTyping() {
    const typingMsg = JSON.stringify({ type: "typing", timestamp: Date.now() });
    for (const session of this.deviceSessions.values()) {
      if (session.ws && session.ws.readyState === WebSocket.OPEN) {
        try {
          session.ws.send(typingMsg);
        } catch (e) { _safeLog.warn("[YOY Link][swallow] " + noteSwallowed("typing.send", e)); }
      }
    }
  }

  // ── Phone Streaming (parity with desktop stream-chunk IPC) ───────────────
  // Streams AI partial output to phones over the existing WS room sessions.
  // Throttled to ~180ms server-side so token-level chunks don't flood the
  // Cloudflare relay. Phone renders plain text while streaming; the final
  // `type:"message"` delivery replaces the streaming bubble with full
  // markdown rendering (same model as desktop stream-chunk → stream-done).
  sendStreamChunk(text, opts = {}) {
    if (this.deviceSessions.size === 0) return;
    // Buffer text chunks; flush immediately on done/reset markers.
    if (typeof text === "string" && text.length > 0) {
      this._streamBuf = (this._streamBuf || "") + text;
    }
    if (opts.done || opts.reset) {
      this._flushStreamBuf(opts);
      return;
    }
    if (this._streamTimer) return; // a flush is already scheduled
    this._streamTimer = setTimeout(() => {
      this._streamTimer = null;
      this._flushStreamBuf(opts);
    }, 180);
  }

  _flushStreamBuf(opts = {}) {
    const buf = this._streamBuf || "";
    this._streamBuf = "";
    if (!buf && !opts.done && !opts.reset && !opts.isFirst) return; // nothing to send
    const payload = JSON.stringify({
      type: "stream",
      text: buf,
      isFirst: !!opts.isFirst,
      done: !!opts.done,
      reset: !!opts.reset,
      streamId: opts.streamId || null,
      timestamp: Date.now(),
    });
    for (const session of this.deviceSessions.values()) {
      if (session.ws && session.ws.readyState === WebSocket.OPEN) {
        try {
          session.ws.send(payload);
        } catch (_) {
          // [AME A132] A half-open phone socket — readyState still OPEN while the
          // underlying pipe is already dead — used to drop EVERY stream chunk here
          // with zero trace: the phone shows a blank/frozen bubble and the desktop
          // cannot distinguish "slow phone" from "stream dead for this device".
          // (The W306 delivery registry only covers the FINAL message, not streaming.)
          // Never break the broadcast to healthy devices; count it and warn once.
          // Deliberately does NOT read any field off the caught error (A128: a hostile
          // getter would re-throw inside the handler).
          // NOTE: the increment stays INLINE on purpose — audit-silent-catch only
          // recognises a plain identifier assignment/update as "surfaced"; routing it
          // through a helper call reclassifies the site as SILENT and the finding stays.
          streamFlushSendFailures++;
          recordStreamFlushFailure(/* alreadyCounted */ true);
        }
      }
    }
  }

  // ── Device Management ────────────────────────────────────────────────────

  /**
   * Generate a single-use device invite URL.
   * Each device gets its own unique relay room token — fully isolated.
   * Expires in 15 minutes.
   */

  /**
   * Stop all sessions and clean up.
   */
  // ── [W324 2026-11-06] Runtime stale-device prune ────────────────────────
  // Hourly sweep so the device quota stays truthful even when the app runs
  // for weeks without a restart. Mirrors the load-time prune in _loadToken()
  // and closes each pruned device's WS session with _removed=true (same
  // flags as removeDevice) so reconnect timers never resurrect it.
  _startStalePruneTimer() {
    if (this._stalePruneTimer) return;
    this._stalePruneTimer = setInterval(() => {
      this._pruneStaleDevices();
    }, 6 * 60 * 60 * 1000);
    if (typeof this._stalePruneTimer.unref === "function") this._stalePruneTimer.unref();
  }

  _pruneStaleDevices() {
    try {
      const STALE_DEVICE_MS = 30 * 24 * 60 * 60 * 1000;
      const now = Date.now();
      const before = this.registeredDevices.length;
      if (!before) return 0;
      const fresh = this.registeredDevices.filter(
        (d) => d && typeof d.lastSeen === "number" && now - d.lastSeen < STALE_DEVICE_MS,
      );
      const pruned = before - fresh.length;
      if (!pruned) return 0;
      const kept = new Set(fresh);
      for (const d of this.registeredDevices) {
        if (kept.has(d)) continue;
        const token = d.token;
        const session = this.deviceSessions && this.deviceSessions.get(token);
        if (session) {
          session._removed = true; // blocks reconnect timers
          if (typeof this._closeDeviceSession === "function") this._closeDeviceSession(token);
          if (this.deviceSessions) this.deviceSessions.delete(token);
        }
      }
      this.registeredDevices = fresh;
      if (typeof this._saveToken === "function") this._saveToken();
      logger.debug(
        `[YOY Link] [W324] Pruned ${pruned} stale device(s) at runtime (unseen >30d) — re-scan QR to re-pair`,
      );
      return pruned;
    } catch (e) {
      logger.debug("[YOY Link] [W324] runtime prune error (non-fatal):", e && e.message);
      return 0;
    }
  }

  stop() {
    if (this._stalePruneTimer) {
      clearInterval(this._stalePruneTimer);
      this._stalePruneTimer = null;
    }
    for (const token of [...this.deviceSessions.keys()]) {
      this._closeDeviceSession(token);
    }
    this.deviceSessions.clear();
    this.initialized = false;
    logger.debug("[YOY Link] Stopped");
  }

  /**
   * Restart with updated config/relay.
   */
  restart(config, relay, options = {}) {
    // [FIX M4 2026-09-17] stop() only clears WS state — preserve configPath,
    // registeredDevices and history so a restart never falls back to defaults.
    // [W1110-A23] forEach() yields the SESSION object; _closeDeviceSession expects the
    // room TOKEN. get(session) was always undefined -> restart() silently left every
    // device socket, its 4 listeners and its ping/reconnect timers alive.
    for (const token of [...this.deviceSessions.keys()]) {
      this._closeDeviceSession(token);
    }
    this.deviceSessions.clear();
    this.initialized = false;
    this.relay = relay || this.relay;
    this.init(config, this.relay, {
      configPath: this.configPath,
      onStatusChange: this.onStatusChange,
      ...options,
    });
  }

  // ── Private: Status Emission ─────────────────────────────────────────────

  _emitStatus(event) {
    if (!this.onStatusChange) return;
    let phonesOnline = 0;
    let connected = false;
    for (const s of this.deviceSessions.values()) {
      if (s.connected) connected = true;
      phonesOnline += s.phonesOnline || 0;
    }
    // [FIX 2026-09-16] Rate-limit noisy events. A 2s reconnect loop used to
    // fire 'disconnected'→renderer repaint→toast every cycle, flooding the UI
    // and making ALL agents feel slow. Same-key events are suppressed for 5s;
    // genuine state CHANGES always pass immediately.
    this._statusLastEmitted = this._statusLastEmitted || new Map();
    const last = this._statusLastEmitted.get(event) || 0;
    const noisy = event === "disconnected" || event === "connected";
    const stateKey = `${event}:${connected}:${phonesOnline}`;
    if (noisy && Date.now() - last < 5000 && this._lastStateKey === stateKey) {
      return; // same state re-announced within 5s — suppress
    }
    this._statusLastEmitted.set(event, Date.now());
    this._lastStateKey = stateKey;
    this.onStatusChange({
      event,
      initialized: this.initialized,
      connected,
      phonesOnline,
      chatLink: this.getChatLink(),
      connectedDevices: this.getRegisteredDevices(),
    });
  }

  // ── Private: Emit to Desktop Renderer ────────────────────────────────────

  _emitToRenderer(channel, data) {
    try {
      const { BrowserWindow } = require("electron");
      const mainWindow = BrowserWindow.getAllWindows()[0];
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(channel, data);
      }
    } catch (e) {
      console.error("[YOY Link] Failed to emit to renderer:", e.message);
    }
  }

  // ── Private: Persistence ─────────────────────────────────────────────────

  _generateToken() {
    // [W310 u2] HMAC room token — verifiable + revocable via secret rotation.
    if (!this._roomTokenSecret) this._roomTokenSecret = RoomToken.mintSecret();
    return RoomToken.deriveRoomToken(this._roomTokenSecret);
  }

  _loadToken() {
    try {
      if (!boundary.exists(this.configPath)) {
        // [W310 u2] fresh install — mint secret now.
        this._roomTokenSecret = RoomToken.mintSecret();
        return;
      }
      const data = JSON.parse(boundary.read(this.configPath, "utf8"));

      // [W310 u2] load persisted secret; bad → mint fresh.
      if (typeof data.roomTokenSecret === "string" && RoomToken.SECRET_RE.test(data.roomTokenSecret)) {
        this._roomTokenSecret = data.roomTokenSecret;
      } else {
        this._roomTokenSecret = RoomToken.mintSecret();
      }

      // v2 format: each device has its own token
      if (data.version === 2 && Array.isArray(data.devices)) {
        const now = Date.now();
        // [FIX 2026-09-16] Stale-device prune — devices unseen >30d are dead
        // pairings (e.g. Jul-4 profile clone copied one phone token into
        // multiple instances -> relay room fights, 2.3s reconnect storms).
        const STALE_DEVICE_MS = 30 * 24 * 60 * 60 * 1000;
        const fresh = data.devices.filter((d) => d && typeof d.lastSeen === "number" && now - d.lastSeen < STALE_DEVICE_MS);
        if (fresh.length < data.devices.length) {
          logger.debug(
            `[YOY Link] Pruned ${data.devices.length - fresh.length} stale device(s) (unseen >30d) — re-scan QR to re-pair`,
          );
        }
        this.registeredDevices = fresh;
        if (data.pendingInvites && Array.isArray(data.pendingInvites)) {
          this.pendingInvites = data.pendingInvites.filter((i) => i.expiresAt > now);
          if (this.pendingInvites.length > 0) {
            logger.debug(`[YOY Link] Restored ${this.pendingInvites.length} active invite(s) from disk`);
          }
        }
        logger.debug(`[YOY Link] Loaded ${this.registeredDevices.length} device(s) from disk (v2)`);
        return;
      }

      // v1 migration: single shared token → reset, devices must re-scan QR
      if (data.token || data.registeredDevices || data.knownDevices) {
        logger.debug("[YOY Link] v1 config detected — migrating to v2 (devices will re-scan QR)");
        this.registeredDevices = [];
        this.pendingInvites = [];
        this._saveToken();
      }
    } catch (e) {
      logger.debug("[YOY Link] Config load error (non-fatal):", e.message);
    }
  }

  _saveToken() {
    try {
      const dir = path.dirname(this.configPath);
      if (!boundary.exists(dir)) boundary.mkdir(dir, { recursive: true });
      const now = Date.now();
      writeFileAtomicSync(
        this.configPath,
        JSON.stringify({
          version: 2,
          devices: this.registeredDevices,
          pendingInvites: this.pendingInvites.filter((i) => i.expiresAt > now),
          // [W310 u2] secret survives restarts; rotation overwrites.
          roomTokenSecret: this._roomTokenSecret || undefined,
          updatedAt: now,
        }),
        "utf8",
      ); /* atomic [ame port 2026-11-01] */
    } catch (e) {
      console.error("[YOY Link] Failed to save config:", e.message);
    }
  }

  // ── Private: History ─────────────────────────────────────────────────────

}

module.exports = { YOYLinkHandler };
// [AME A132] test seams — deliberately OFF the export literal above, which r38 G9
// pins verbatim (/module\.exports = \{ YOYLinkHandler \};/).
module.exports.__getStreamFlushSendFailures = __getStreamFlushSendFailures;
// warn-once budget is process-global by design; a pin test resets it to observe
// "first failure warns" deterministically.
module.exports.__resetStreamFlushSendFailures = () => { streamFlushSendFailures = 0; };
// Device session + phone-topics family lives in ./yoy-link-device-methods.js (AME Cycle 32 split)

// [AME b1] bind carved device+history methods BEFORE any apply* decorator reads the prototype
// (defineProperty — class prototype methods are non-enumerable, Object.assign would copy nothing)
for (const name of Object.getOwnPropertyNames(YOYLinkHandlerParts.prototype)) {
  if (name === "constructor") continue;
  Object.defineProperty(YOYLinkHandler.prototype, name, Object.getOwnPropertyDescriptor(YOYLinkHandlerParts.prototype, name));
}

applyYoyLinkDeviceMethods(YOYLinkHandler, { WebSocket, _safeLog, MAX_DEVICES, deliverConfirmed });
// W290 phone-media persistence + delivery ack lives in ./yoy-link-media-methods.js
applyYoyLinkMediaMethods(YOYLinkHandler, { WebSocket });
// [W292] phone remote controls (stop + api key) — decorator mixin, kept out of
// the r38 pinned device-methods file (same lesson as W290 media-ack)
const { applyYoyLinkRemoteControlMethods } = require('./yoy-link-remote-control-methods.js');
const { getPath: _rcGetPath } = require('../runtime/paths');
applyYoyLinkRemoteControlMethods(YOYLinkHandler, { getPath: _rcGetPath });
// [W308] eye-view mixin.
const { applyYoyLinkEyevueMethods } = require('./yoy-link-eyevue-methods.js');
applyYoyLinkEyevueMethods(YOYLinkHandler, {});
// [W309-u1] TTS mute mixin.
const { applyYoyLinkVoiceMethods } = require('./yoy-link-voice-methods.js');
applyYoyLinkVoiceMethods(YOYLinkHandler, { getPath: _rcGetPath });
// [W310 u1] invite-enforce mixin.
const { applyYoyLinkInviteEnforceMethods } = require('./yoy-link-invite-enforce-methods.js');
applyYoyLinkInviteEnforceMethods(YOYLinkHandler, {});
// [W310 u3] revoke-all mixin.
const { applyYoyLinkRevokeMethods } = require('./yoy-link-revoke-methods.js');
applyYoyLinkRevokeMethods(YOYLinkHandler, {});
// [#1249] dead-room circuit: phone reconnect clears dead state (decorator wraps
// _handleDeviceMessage BEFORE the registration gate, keeping the gate outermost per W297).
const { applyYoyLinkRoomHealthMethods } = require('./yoy-link-room-health-methods.js');
const boundary = require("../runtime/util/boundary-fs");
applyYoyLinkRoomHealthMethods(YOYLinkHandler);
// [W297] MUST be applied LAST — it wraps _handleDeviceMessage/_pushTopicsSnapshot.
// [AME A132] the gate CLONES _flushStreamBuf (applied last, it replaces the head-file
// version = the live path), so the same failure recorder must reach it. Handed over as
// a static because the apply() argument list below is pinned verbatim by
// w310-room-token D1 — it must stay byte-identical.
YOYLinkHandler.__recordStreamFlushFailure = recordStreamFlushFailure;
applyYoyLinkRegistrationGate(YOYLinkHandler, { logger });

