// yoy-link-phone-message-methods.js - phone-message dispatch family split from
// yoy-link-device-methods.js (debt row 9.0, 2026-11-18).
//
// ROOT CAUSE of the red main: #3628 split _handleDeviceMessage CC194 into a dispatch
// plus handlers, which pushed the part file to 45,719B - over the r38 43,000B red
// line - while leaving every byte-pin test pointing at the pre-split shape. The
// behaviour was preserved (see the equivalence proof in the row), so the fix is to
// restore headroom by moving the family OUT, not to raise the line.
//
// The 224 lines below are a BYTE-EXACT move: no statement, comment, string or
// ordering change. Only this wrapper is new - the same prototype-wiring mixin
// pattern already certified for yoy-link-topics-bridge.js (u648).
//
// Owners stay in yoy-link-device-methods.js and are INJECTED, so logError and
// SESSION_GAP_MS each still have exactly one definition (r38 G6 unaffected).

const logger = require('../runtime/logger.js');

function applyYoyLinkPhoneMessageMethods(YOYLinkHandler, owners = {}) {
  if (typeof owners.logError !== 'function') {
    throw new Error('yoy-link-phone-message-methods: owners.logError required');
  }
  if (typeof owners.SESSION_GAP_MS !== 'number') {
    throw new Error('yoy-link-phone-message-methods: owners.SESSION_GAP_MS required');
  }
  const logError = owners.logError;
  const SESSION_GAP_MS = owners.SESSION_GAP_MS;

  /**
   * Dispatch: one dedicated method per message type.
   * [BEAT 2026-11-18 CC194] Lifted out of the former 194-point monolith. Every
   * extracted body is byte-verbatim (statements, comments, strings, ordering).
   * Dispatch ORDER is load-bearing and unchanged: pong fast-path first, and the
   * topic_control envelope guard runs BEFORE the generic phone-message route.
   */
  YOYLinkHandler.prototype._handleDeviceMessage = async function(msg, token, session) {
    // ── Pong: reset liveness timer ────────────────────────────────────────
    if (msg.type === "pong") return this._onDevicePong(session);
    if (msg.type === "status") return this._onDeviceStatus(msg, token, session);
    if (msg.type === "device_hello" || msg.type === "hello") return this._onDeviceHello(msg, token, session);
    if (msg.type === "device_list") return this._onDeviceList(msg, session);
    if (msg.type === "request_history") return this._onDeviceRequestHistory(token);
    if (msg.type === "topic_control" && msg.from === "phone") return this._onDeviceTopicControl(msg, token);
    if (
      msg.type === "message" &&
      msg.from === "phone" &&
      typeof msg.text === "string" &&
      msg.text.startsWith("{") &&
      msg.text.includes('"topic_control"')
    ) {
      try {
        const _tc = JSON.parse(msg.text);
        if (_tc && _tc.yoyControl === true && _tc.topic_control) {
          this._handlePhoneTopicControl(_tc.topic_control, token);
          return; // control command — never route to AI
        }
      } catch (_tcErr) {
        // Not control JSON — fall through to normal chat handling.
        logError('topic_control_parse', _tcErr);
      }
    }
    if (msg.type === "settings-sync" && msg.from === "phone") return this._onDeviceSettingsSync(msg);
    if (msg.type === "message" && msg.from === "phone") return this._onDevicePhoneMessage(msg, token);
  };

  YOYLinkHandler.prototype._onDevicePong = function(session) {
    // ── Pong: reset liveness timer ────────────────────────────────────────
      session._lastPong = Date.now();
      // [FIX 2026-09-16] Application-level pong = relay proven alive.
      // ONLY here may reconnect backoff reset (not on mere 'open').
      if (!session._aliveConfirmed) {
        session._aliveConfirmed = true;
        session.reconnectDelay = 2000;
      }
      return;
  };

  YOYLinkHandler.prototype._onDeviceStatus = function(msg, token, session) {
    // ── Status events from relay ──────────────────────────────────────────
      // [FIX W4b 2026-09-20 PRESENCE-SYNC] Relay sends a `connected` snapshot on
      // every (re)connect including phones_online. Without this, any phone already
      // in the room BEFORE the desktop socket (re)connects is invisible:
      // phonesOnline stays 0 → history/settings pushes silently skipped.
      // Classic case: desktop restart while phone online — phone_connected fired
      // while desktop was down, snapshot is the only recovery signal.
      if (msg.event === "connected" && typeof msg.phones_online === "number") {
        if (session.phonesOnline !== msg.phones_online) {
          session.phonesOnline = msg.phones_online;
          logger.debug(
            `[YOY Link] Room (re)connected — ${msg.phones_online} phone(s) already online: ${token.substring(0, 6)}...`,
          );
          if (msg.phones_online > 0) {
            this._pushHistoryToDevice(token);
            this._pushSettingsToDevice(token);
            this._emitStatus("phone_connected");
          }
        }
      }
      if (msg.event === "phone_connected") {
        session.phonesOnline = msg.count || 1;
        logger.debug(
          `[YOY Link] Phone connected on room ${token.substring(0, 6)}... (${session.phonesOnline} device(s))`,
        );

        // Find which registered device this is
        const device = this.registeredDevices.find((d) => d.token === token);
        const deviceId = device ? device.id : token;
        const devState = this._getDeviceState(deviceId);

        // P4: Auto-clear stale operational state on new phone sessions
        const gap = devState.lastPhoneActivityAt ? Date.now() - devState.lastPhoneActivityAt : Infinity;
        if (gap > SESSION_GAP_MS) {
          devState.currentSessionFile = null;
          // [V1 Cleanup] OperationalStateStore removed — Pure DCI manages its own session lifecycle
        }

        // Push last 25 messages to this device
        this._pushHistoryToDevice(token);
        this._pushSettingsToDevice(token); // [FIX 2026-09-15] method exists on the prototype
        this._emitStatus("phone_connected");
      } else if (msg.event === "phone_disconnected") {
        session.phonesOnline = msg.count || 0;
        logger.debug(
          `[YOY Link] Phone disconnected on room ${token.substring(0, 6)}... (${session.phonesOnline} device(s))`,
        );
        this._emitStatus("phone_disconnected");
      }
      return;
  };

  YOYLinkHandler.prototype._onDeviceHello = function(msg, token, session) {
    // ── Hello from phone — device registration ────────────────────────────
    // relay.yoyai.io intercepts {type:'hello'} as relay protocol — use 'device_hello'
    // Keep 'hello' as fallback for backward compatibility with older phone versions
      const inviteCode = msg.invite || null;
      const devToken = msg.dev || null;
      const now = Date.now();

      const deviceName = msg.deviceName || "Unknown Device";
      const platform = msg.platform || null;
      const location = msg.location ? msg.location.display || msg.location.city || null : null;

      logger.debug(
        `[YOY Link] hello on room ${token.substring(0, 6)}... | device: ${deviceName}` +
          ` | invite: ${inviteCode ? inviteCode.substring(0, 8) + "…" : "none"}`,
      );

      if (inviteCode) {
        return this._registerDeviceWithInvite(msg, token, session, inviteCode, now, deviceName, platform, location);
      } else if (devToken) {
        return this._refreshReturningDevice(msg, token, session, devToken, now);
      } else {
        // No invite code and no dev token — phone hasn't gone through the Connection Gate
        // Do NOT register. Phone must tap "Connect to YOY AI Agent" first.
        logger.warn(
          `[YOY Link] hello with no invite/token on room ${token.substring(0, 6)}... — waiting for Connection Gate`,
        );
      }
      return;
  };

  YOYLinkHandler.prototype._onDeviceList = function(msg, session) {
    // ── Device list update ───────────────────────────────────────────────
      if (session) {
        session.phonesOnline = Array.isArray(msg.devices) ? msg.devices.length : 0;
      }
      this._emitStatus("device_list_updated");
      return;
  };

  YOYLinkHandler.prototype._onDeviceRequestHistory = function(token) {
    // ── Phone requesting history sync ────────────────────────────────────
      logger.debug(`[YOY Link] History sync requested on room ${token.substring(0, 6)}...`);
      this._pushHistoryToDevice(token);
      // [W1 2026-09-20 TOPICS-BRIDGE] Pair history with a fresh topics snapshot
      setTimeout(() => this._pushTopicsSnapshot(token), 300);
      return;
  };

  YOYLinkHandler.prototype._onDeviceTopicControl = function(msg, token) {
    // ── [W1 2026-09-20 TOPICS-BRIDGE] Phone topic control commands ────────
    // Phone → desktop topic operations (switch/create/rename/delete/pin/archive).
    // Arrives wrapped in the chat envelope ({type:'message',text:'{yoyControl...}'})
    // because relay /api/send only guarantees delivery for chat-shaped messages.
    // Intercepted BEFORE AI routing so control commands never become chat bubbles.
      this._handlePhoneTopicControl(msg, token);
      return;
  };

  YOYLinkHandler.prototype._onDeviceSettingsSync = function(msg) {
    // ── Settings sync from phone ──────────────────────────────────────
      logger.debug(`[YOY Link] Settings sync from phone:`, JSON.stringify(msg.settings || {}));
      const mainWindow = require("electron").BrowserWindow.getAllWindows()[0];
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("settings-from-phone", msg.settings || {});
      }
      return;
  };

  YOYLinkHandler.prototype._onDevicePhoneMessage = async function(msg, token) {
    // ── Incoming message from phone ──────────────────────────────────────
    const gate = this._gatePhoneMessage(msg, token);
    if (!gate) return;
    const { device, deviceId, devState, msgText } = gate;

      // [W290 P0] persist bytes -> ack the phone: yoy-link-media-methods.js
      const _savedMediaPath = (await this._ingestPhoneMedia(deviceId, msg, devState, token)).savedPath;

      // ── Slash commands ──────────────────────────────────────────────────
      // v1.6.0: All slash commands pass through to relay for processing.
      // Relay handles them centrally — no need to intercept here.
      if (msgText?.trim().startsWith("/")) {
        // Fall through to relay — all command logic is in relay.js
      }

      // Send typing to ALL rooms — everyone sees "AI is thinking"
      this.sendTyping();

    const messageText = this._buildPhoneMessageText(msg, devState);

    const attachments = this._buildPhoneAttachments(msg, devState, messageText, _savedMediaPath);

      // ── Group chat: forward sender's message to all other device rooms ───
      // Everyone sees what each person typed in real-time
      if (this.registeredDevices.length > 1 && msg.text) {
        const senderLabel = device ? `📱 ${device.deviceName}` : "📱 Phone";
        const forwardText = `${senderLabel}: ${msg.text}`.trim();
        // Fire-and-forget — do not await, don't block AI routing
        this.send(forwardText, null, { excludeToken: token }).catch((_fwd) => logError('group_forward_send', _fwd));
      }

      // ── Route to AI engine ───────────────────────────────────────────────
      // [W341 2026-11-07] Caption-less media is STORED but never starts an AI
      // turn. The 2026-11-05 Boss directive removed synthetic prompts, yet
      // receiveMessage still fired on empty text — a U-turned echo could then
      // answer itself. No user text → no AI turn.
      if (this.relay && (messageText || "").trim()) {
        await this.relay.receiveMessage("yoy-link", {
          text: messageText,
          displayText: msg.text || "",
          from: "phone",
          messageId: msg.id,
          attachments,
          location: msg.location || null,
          thinkDepth: msg.thinkDepth || 0,
          contextProfile: msg.contextProfile || this._lastSettings?.contextProfile || "balanced",
          // [W1 2026-09-20 TOPICS-BRIDGE] Phone messages bind to the topic the
          // phone is currently viewing (mid-stream isolation parity with desktop)
          topicId: this.phoneActiveTopicId || undefined,
        });
      }
  };
}

module.exports = { applyYoyLinkPhoneMessageMethods };
