// yoy-link-device-methods.js - device-session + phone-topics split from yoy-link.js (AME C32)
// 10 methods by prototype-wiring mixin, chatroom house style (cf. C31 telegram-media-methods.js);
// bodies byte-verbatim from yoy-link.js @ 7df711bb, headers adapted to assignment form.
// WebSocket/_safeLog/MAX_DEVICES stay in yoy-link.js -> injected via deps.
// [W290] media persistence + ack: yoy-link-media-methods.js (2026-10-29).

const crypto = require("crypto");
const logger = require('../runtime/logger.js');
const { applyYoyLinkTopicsBridge } = require('./yoy-link-topics-bridge.js');
const { applyYoyLinkPhoneMessageMethods } = require('./yoy-link-phone-message-methods.js'); // [DEBT 9.0] phone-message carve

const SESSION_GAP_MS = 30 * 60 * 1000; // 30 minutes — new phone session threshold
const CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes — image cache TTL
const PING_INTERVAL_MS = 30000; // 30s — saves ~83% Cloudflare Worker requests vs 8s

// [2026-11-10 P0] deviceId can arrive as a NUMBER (relay `device.id` is often
// numeric) or an object id; `?.` only guards null/undefined, so
// `session.deviceId?.substring(...)` threw "substring is not a function" inside
// a setInterval callback → uncaughtException → whole app crash (David, 08:21Z).
// Normalize ONCE at every session-write boundary; also keeps the
// _deviceSessionState Map keys consistent (number vs string would fragment it).
function _normDeviceId(v) {
  if (v === null || v === undefined) return v;
  return typeof v === "string" ? v : String(v);
}
const RECONNECT_CAP_MS = 30000; // 30s max reconnect delay
const RECONNECT_TOAST_COOLDOWN_MS = 5 * 60 * 1000; // 5 min — don't spam reconnection toast

// [W1109 2026-11-09] Bounded degraded-path trail for the device/phone path.
// Every swallowed error is recorded ONCE per code and capped, so a wedged phone
// session can never flood the log. Only err.code / err.name is reported —
// err.message can carry room tokens or absolute paths and must never be logged.
const _degradedCodes = new Set();
let _degradedTrailFailures = 0;
function logError(code, err) {
  if (_degradedCodes.has(code) || _degradedCodes.size >= 16) return;
  _degradedCodes.add(code);
  try {
    const detail = (err && (err.code || err.name)) || 'unknown';
    logger.warn(`[YOY Link] degraded: ${code} (${detail})`);
  } catch (_trailErr) {
    _degradedTrailFailures += 1;
  }
}

function applyYoyLinkDeviceMethods(YOYLinkHandler, deps = {}) {
  const _req = (n) => () => { throw new Error('yoy-link-device-methods: deps.' + n + ' required'); };
  const MAX_DEVICES = deps.MAX_DEVICES;
  if (typeof MAX_DEVICES !== 'number') throw new Error('yoy-link-device-methods: deps.MAX_DEVICES required');
  const WebSocket = deps.WebSocket || _req('WebSocket');
  const _safeLog = deps._safeLog || { log: _req('_safeLog'), error: _req('_safeLog'), warn: _req('_safeLog') };
  const _deliver = deps.deliverConfirmed || _req('deliverConfirmed');

  // ── Private: Session Management ──────────────────────────────────────────

  /**
   * Open a dedicated WebSocket connection for one device room.
   * token: relay room token for this device
   * deviceId: registered device id (null for pending invite rooms)
   */
  YOYLinkHandler.prototype._connectDeviceSession = function(token, deviceId) {
    // [FIX 2026-09-16] Reuse ANY existing session for this token (not just OPEN).
    // Previously only OPEN sessions were skipped — calling while CONNECTING or
    // mid-close built a NEW session object, overwrote the map entry, reset
    // reconnectDelay to 2000ms and orphaned the old session's timers. Under
    // server-side rejection this produced connect→kicked→2s→connect forever
    // (2027-loop incident, 14:23 UTC Sep 16).
    const existing = this.deviceSessions.get(token);
    if (existing) {
      if (existing.ws && existing.ws.readyState === WebSocket.OPEN) {
        logger.debug(`[YOY Link] Session already open: ${token.substring(0, 6)}...`);
        return;
      }
      if (!existing._removed) {
        existing.deviceId = _normDeviceId(deviceId) ?? existing.deviceId;
        logger.debug(`[YOY Link] Session exists (state=${existing.ws ? existing.ws.readyState : "none"}) — reusing: ${token.substring(0, 6)}...`);
        return;
      }
    }

    const session = {
      ws: null,
      connected: false,
      phonesOnline: 0,
      pingTimer: null,
      reconnectTimer: null,
      reconnectDelay: 2000,
      deviceId: _normDeviceId(deviceId),
      _lastReconnectToast: 0,
    };
    this.deviceSessions.set(token, session);
    this._openDeviceWs(token, session);
  }

  /**
   * [W1110-A23] Fire-and-forget device work (history/topics push, reconnect toast).
   * Skipped once the session is torn down, and the handle is unref'd so a pending
   * push can never pin the event loop after the room is gone.
   */
  function _deferDeviceTask(session, fn, ms) {
    const t = setTimeout(() => {
      if (!session || session._removed) return;
      try {
        fn();
      } catch (_deferErr) {
        logError('defer_device_task', _deferErr);
      }
    }, ms);
    if (t && typeof t.unref === "function") t.unref();
    return t;
  }

  YOYLinkHandler.prototype._openDeviceWs = function(token, session) {
    const url = `${this.relayUrl}?token=${encodeURIComponent(token)}&role=desktop`;
    _safeLog.log(`[YOY Link] Connecting room: ${token.substring(0, 6)}...`);

    // [W1110-A23] Detach any previous socket BEFORE allocating a new one.
    // Reconnect used to assign session.ws directly, leaving the old socket's four
    // closures (open/message/close/error) attached forever — every reconnect pinned
    // this handler + session, and a stale 'close' could schedule a *second*
    // reconnect, putting two desktop sessions in the same room.
    this._detachDeviceWs(session);

    try {
      session.ws = new WebSocket(url);
    } catch (e) {
      _safeLog.log(`[YOY Link] WS init failed (${token.substring(0, 6)}...):`, e.message);
      this._scheduleDeviceReconnect(token, session);
      return;
    }

    session.ws.on("open", () => {
      _safeLog.log(`[YOY Link] Room connected: ${token.substring(0, 6)}...`);
      session.connected = true;
      // P1-3: Send reconnection toast to phone — ONLY if phones online and rate-limited
      const now = Date.now();
      if (session._wasConnected && session.phonesOnline > 0) {
        const sinceLastToast = now - (session._lastReconnectToast || 0);
        if (sinceLastToast >= RECONNECT_TOAST_COOLDOWN_MS) {
          session._lastReconnectToast = now;
          _deferDeviceTask(session, () => this.send("🔄 YOY desktop reconnected — sync active", null, token).catch((_te) => logError('reconnect_toast', _te)), 2000);
        }
      }
      session._wasConnected = true;
      // [FIX 2026-09-16] Only reset backoff once the relay has PROVEN alive
      // (application-level pong received). A server that accepts the WS then
      // immediately kicks it must NOT reset backoff — that created the 2s loop.
      session._aliveConfirmed = false;
      this._startDevicePing(session);
      this._emitStatus("connected");
      // Push history so phone HTTP pre-fetch always has data after desktop restart
      if (this._chatHistory.length > 0) {
        _deferDeviceTask(session, () => this._pushHistoryToDevice(token), 1500);
      }
      // [W1 2026-09-20 TOPICS-BRIDGE] Phone connected → push topics snapshot
      // (scoped to this device's room token)
      _deferDeviceTask(session, () => this._pushTopicsSnapshot(token), 1800);
    });

    session.ws.on("message", (data) => {
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch (e) {
        return;
      }
      this._handleDeviceMessage(msg, token, session);
    });

    session.ws.on("close", () => {
      session.connected = false;
      session.phonesOnline = 0;
      this._stopDevicePing(session);
      // [W1110-A23] A torn-down session must never resurrect itself. _detachDeviceWs()
      // removes listeners first, but a 'close' already queued on the event loop can
      // still land here — bail before it schedules another reconnect.
      if (session._removed) return;
      this._emitStatus("disconnected");

      // Only reconnect if room is still needed
      const isRegistered = this.registeredDevices.some((d) => d.token === token);
      const isPending = this.pendingInvites.some((i) => i.deviceToken === token && i.expiresAt > Date.now());
      if (isRegistered || isPending) {
        this._scheduleDeviceReconnect(token, session);
      } else {
        // Orphaned room — remove session entirely
        this.deviceSessions.delete(token);
        logger.debug(`[YOY Link] Orphaned room removed: ${token.substring(0, 6)}...`);
      }
    });

    session.ws.on("error", (e) => {
      // 'close' fires after 'error' — reconnect handled there.
      // DO NOT replace session.ws here (causes orphaned listener cascade).
      _safeLog.log(`[YOY Link] WS error (${token.substring(0, 6)}...):`, e.message);
    });
  }

  /**
   * [W1110-A23] Tear one socket down cleanly: count + drop the listeners FIRST (so a
   * queued 'close' cannot schedule a reconnect), then close/terminate the handle so a
   * half-open socket does not keep living. Idempotent — safe to call twice.
   */
  YOYLinkHandler.prototype._detachDeviceWs = function(session) {
    if (!session) return;
    const ws = session.ws;
    session.ws = null;
    session.connected = false;
    if (!ws) return;
    try {
      if (typeof ws.removeAllListeners === "function") ws.removeAllListeners();
      else if (typeof ws.removeListener === "function" && ws._yoyW1110Listeners) {
        for (const [ev, fn] of ws._yoyW1110Listeners) ws.removeListener(ev, fn);
      }
    } catch (_detachErr) {
      logError('device_ws_listener_detach', _detachErr);
    }
    try {
      if (typeof ws.terminate === "function") ws.terminate();
      else if (typeof ws.close === "function") ws.close();
    } catch (err) {
      logError('device_ws_close', err);
    }
  }

  YOYLinkHandler.prototype._closeDeviceSession = function(token) {
    const session = this.deviceSessions.get(token);
    if (!session) return;
    // Terminal flag first: pending reconnect timers / queued close events bail out.
    session._removed = true;
    this._stopDevicePing(session);
    if (session.reconnectTimer) {
      clearTimeout(session.reconnectTimer);
      session.reconnectTimer = null;
    }
    this._detachDeviceWs(session);
    /* [W1110-A23] _detachDeviceWs owns the close primitive (terminate → close
     * fallback) — a duplicate session.ws.close() here raced against reconnect
     * timers. Null-out still happens inside the detach helper. */
    session.connected = false;
  }

  YOYLinkHandler.prototype._scheduleDeviceReconnect = function(token, session) {
    // [W1110-A23] Never schedule work for a session that was explicitly closed.
    if (session._removed) return;
    if (session.reconnectTimer) clearTimeout(session.reconnectTimer);
    session.reconnectTimer = setTimeout(() => {
      session.reconnectTimer = null;
      // Bail immediately if this session was explicitly removed
      if (session._removed) {
        this.deviceSessions.delete(token);
        return;
      }
      // Re-check room is still needed before reconnecting
      const isRegistered = this.registeredDevices.some((d) => d.token === token);
      const isPending = this.pendingInvites.some((i) => i.deviceToken === token && i.expiresAt > Date.now());
      if (!isRegistered && !isPending) {
        this.deviceSessions.delete(token);
        return;
      }
      if (!session.connected && this.initialized) {
        logger.debug(`[YOY Link] Reconnecting room: ${token.substring(0, 6)}...`);
        this._openDeviceWs(token, session);
      }
    }, session.reconnectDelay);
    // [W1110-A23] An idle device room must not pin the event loop.
    if (session.reconnectTimer && typeof session.reconnectTimer.unref === "function") {
      session.reconnectTimer.unref();
    }
    // Exponential backoff capped at 30s
    session.reconnectDelay = Math.min(session.reconnectDelay * 1.5, RECONNECT_CAP_MS);
  }

  YOYLinkHandler.prototype._startDevicePing = function(session) {
    this._stopDevicePing(session);
    // ONLY track application-level JSON pongs.
    // Cloudflare's edge layer responds to WS-level PINGs even after the
    // Durable Object is evicted — so ws.ping() / 'pong' event is unreliable
    // for zombie detection.  We send {type:'ping'} and expect {type:'pong'}
    // back from the relay application layer.  _handleDeviceMessage sets
    // session._lastPong on receipt.  If ≥25s without a JSON pong, the DO
    // is dead — terminate and let the reconnect loop fix it.
    session._lastPong = Date.now(); // initialise — assume alive on connect
    session.pingTimer = setInterval(() => {
      if (!session.ws || session.ws.readyState !== WebSocket.OPEN) return;
      // ── Zombie detection (application-level) ──────────────────────────
      const silentMs = Date.now() - (session._lastPong || 0);
      if (silentMs > 90000) {
        // 90s = 3 missed pongs at 30s interval (was 25s which was < ping interval)
        logger.debug(
          `[YOY Link] ⚠️  Zombie WS on ${String(session.deviceId ?? "?").substring(0, 6)}... (${Math.round(silentMs / 1000)}s no JSON pong) — forcing reconnect`,
        );
        try {
          session.ws.terminate();
        } catch(_){if(global.YOY_DEBUG)console.warn('[catch]',_?.message?_.message:String(_).slice(0,80))}
        return; // close event → _scheduleDeviceReconnect
      }
      try {
        session.ws.send(JSON.stringify({ type: "ping", timestamp: Date.now() }));
      } catch (e) {
        logError('device_ping_send', e); // close event still drives reconnect
      }
    }, PING_INTERVAL_MS);
    // [W1110-A23] unref: a background device ping loop must not keep the process alive.
    if (session.pingTimer && typeof session.pingTimer.unref === "function") {
      session.pingTimer.unref();
    }
  }

  YOYLinkHandler.prototype._stopDevicePing = function(session) {
    if (session.pingTimer) {
      clearInterval(session.pingTimer);
      session.pingTimer = null;
    }
  }

  // ── Private: Per-Device Session State ────────────────────────────────────

  YOYLinkHandler.prototype._getDeviceState = function(deviceId) {
    if (!this._deviceSessionState.has(deviceId)) {
      this._deviceSessionState.set(deviceId, {
        currentSessionFile: null,
        sessionFileTimestamp: null,
        sessionFileUsed: false,
        phoneImageCache: null,
        lastPhoneActivityAt: null,
      });
    }
    return this._deviceSessionState.get(deviceId);
  }

  // ── Private: Message Handling ─────────────────────────────────────────────

  /**
   * Handle an incoming WebSocket message for a specific device room.
   * token: relay room token (identifies which device this is from)
   * session: the WS session object for this device
   */
  // [DEBT ROW 9.0 2026-11-18] The phone-message dispatch family (dispatch + 9 handlers,
  // 224 lines) now lives in yoy-link-phone-message-methods.js. Bodies moved byte-exactly;
  // the owners below stay here and are injected, so each has one definition.
  applyYoyLinkPhoneMessageMethods(YOYLinkHandler, { logError, SESSION_GAP_MS });
  /**
   * Consume an invite and register (or refresh) the requesting device.
   * Body lifted byte-verbatim from the former monolithic hello branch;
   * the token-rotation try/catch moved to _rotateRoomTokenAfterRegistration.
   */
  YOYLinkHandler.prototype._registerDeviceWithInvite = function(msg, token, session, inviteCode, now, deviceName, platform, location) {
        // Validate and consume single-use invite
        this.pendingInvites = this.pendingInvites.filter((i) => i.expiresAt > now);
        const invite = this.pendingInvites.find((i) => i.code === inviteCode && i.deviceToken === token);

        if (invite) {
          // Consume invite
          this.pendingInvites = this.pendingInvites.filter((i) => i.code !== inviteCode);

          // Check not already registered (idempotent)
          const existing = this.registeredDevices.find((d) => d.token === token);
          if (!existing) {
            // [S3 guard] After rotation the token variable no longer matches any session
            if (this.registeredDevices.length >= MAX_DEVICES) {
              logger.warn(`[YOY Link] Max devices (${MAX_DEVICES}) — rejecting:`, deviceName);
              // Close the orphaned invite session
              this._closeDeviceSession(token);
              this.deviceSessions.delete(token);
              this._saveToken();
              return;
            }

            // [FIX S3 2026-09-17] The invite URL carried the PERMANENT room token.
            // Anyone who captured the URL (screenshot/share/clipboard) permanently
            // owned the room: could read every push and inject messages to the AI.
            // Rotation: mint a FRESH room token now; the invite token dies with the invite.
            const _oldToken = token;
            const _freshToken = crypto.randomBytes(24).toString("base64url");
            token = _freshToken;

            const newDevice = {
              id: crypto.randomBytes(6).toString("hex"),
              token: _freshToken,
              inviteCode,
              deviceName,
              platform,
              location,
              firstSeen: now,
              lastSeen: now,
            };
            // Bind deviceId to this session now that it's registered
            session.deviceId = _normDeviceId(newDevice.id);
            this.registeredDevices.push(newDevice);
            this._saveToken();

            // [FIX S3 2026-09-17] Re-home the WS session under the fresh token:
            // close invite-token session, reopen with fresh token, tell the phone
            // its new permanent token (old invite token is now dead).
            this._rotateRoomTokenAfterRegistration(_oldToken, _freshToken, newDevice);
            logger.warn(
              `[YOY Link] ✅ Device registered: ${deviceName} (id: ${newDevice.id}, room: ${token.substring(0, 6)}...)`,
            );
            // Confirm registration to the phone via HTTP POST — triggers gate → chatroom transition
            // NOTE: relay WS (role=desktop) is receive-only — desktop→phone requires HTTP POST
            // r5: registered_ok -> fresh room
            // (relay 200 {sent:0} = silent drop)
            // deliverConfirmed retries + warns
            // (replaces the fire-and-forget fetch)
            _deliver(
              token,
              { type: "registered_ok", deviceId: newDevice.id, deviceName: newDevice.deviceName },
              "registered_ok",
            );
            // r5 marker:
            //
            void 0;
            this._emitStatus("new_device_registered");
            // [W1 2026-09-20 TOPICS-BRIDGE] Fresh device just landed → topics
            // snapshot immediately (don't wait for its reconnect timing).
            setTimeout(() => this._pushTopicsSnapshot(token), 1500);
          } else {
            // Idempotent re-registration
            existing.lastSeen = now;
            session.deviceId = existing.id;
            this._saveToken();
            logger.debug(`[YOY Link] Returning device (re-registered): ${deviceName}`);
          }
        } else {
          // Invite not found — may be a returning device with expired invite
          const existingByCode = this.registeredDevices.find((d) => d.inviteCode === inviteCode && d.token === token);
          if (existingByCode) {
            existingByCode.lastSeen = now;
            session.deviceId = existingByCode.id;
            this._saveToken();
            logger.debug(`[YOY Link] Returning device (invite already consumed): ${deviceName}`);
          } else {
            logger.warn(`[YOY Link] ⚠️ Unknown/expired invite on room ${token.substring(0, 6)}... — notifying phone`);
            // [FIX 2026-09-21 PAIRING-EXPIRED] Never drop silently — tell the phone so it
            // can show an actionable message + one-tap re-pair instead of spinning forever.
            try {
              fetch(`https://relay.yoyai.io/api/send/${token}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  type: "message",
                  text: JSON.stringify({ yoyControl: true, v: 2, type: "pairing_expired", pairing_expired: true, reason: "invite_expired_or_unknown" }),
                  from: "desktop",
                }),
                signal: AbortSignal.timeout(6000),
              }).catch((_fe) => logError('pairing_expired_fetch', _fe));
            } catch (_pe) { logError('pairing_expired_notice', _pe); }
          }
        }
  };

  /**
   * Post-registration room-token rotation. Body byte-verbatim; parameter
   * names kept identical to the former closure locals on purpose.
   */
  YOYLinkHandler.prototype._rotateRoomTokenAfterRegistration = function(_oldToken, _freshToken, newDevice) {
            try {
              const _oldSession = this.deviceSessions.get(_oldToken);
              // [FIX 2026-09-19 RELAY-ENVELOPE] relay /api/send rewraps every POST
              // as {type:'message', from:'desktop', text:...} — control types like
              // token_rotated are STRIPPED and arrive as empty chat bubbles. Verified
              // by live relay probe 2026-09-19. So we carry the control payload in
              // the text field as a JSON envelope — the phone unwraps it (chat.js).
              const _rotEnvelope = JSON.stringify({
                text: JSON.stringify({
                  yoyControl: true,
                  type: "token_rotated",
                  newToken: _freshToken,
                  reason: "security",
                  timestamp: Date.now(),
                }),
              });
              const _sendRot = (ws) => {
                // WS is receive-only against relay — kept as no-op fallback only
                if (ws && ws.readyState === WebSocket.OPEN) {
                  try { ws.send(_rotEnvelope); } catch (_e2) { logError('token_rotated_ws_send', _e2); }
                }
              };
              const _postRot = (roomToken) => {
                // r5: confirmed delivery
                // (relay 200 {sent:0} = lost)
                // retry until sent>=1
                _deliver(roomToken, _rotEnvelope, "token_rotated");
              };
              // r5: no raw fetch here
              // r5 marker:
              void 0;
              //

              // [FIX 2026-09-19 ROTATION-RACE] Old order was: evict relay → close
              // old session → send token_rotated. The relay evict kicked the phone
              // (WS close 4003 "Device removed by user") BEFORE token_rotated could
              // be delivered — the phone never learned its new room and sat on
              // "Connecting..." forever. 100% of new-device registrations died here.
              // Also fixed: _closeDeviceSession(_oldSession) passed the session
              // OBJECT instead of the token — silent no-op, old socket never closed.
              // New order:
              //   1. send token_rotated on the still-open phone socket
              //   2. open the fresh-token desktop session (phone follows via reconnect)
              //   3. belt & braces: re-send rotation on the fresh room
              //   4. grace period (2s) so the relay flushes the message and the phone
              //      migrates — THEN close old session (by TOKEN) and evict old room
              _postRot(_oldToken); // primary channel: phone is still in the OLD room
              if (_oldSession) {
                _sendRot(_oldSession.ws); // belt & braces (no-op if relay swallows)
              }
              this._connectDeviceSession(_freshToken, newDevice.id);
              const _freshSession = this.deviceSessions.get(_freshToken);
              if (_freshSession) {
                _sendRot(_freshSession.ws);
              }
              setTimeout(() => _postRot(_freshToken), 1200); // belt & braces on new room
              setTimeout(() => {
                try {
                  if (_oldSession) {
                    this._closeDeviceSession(_oldToken);
                    this.deviceSessions.delete(_oldToken);
                  }
                  this._notifyRelayDeviceRemoved(_oldToken);
                } catch (_graceErr) {
                  logger.debug("[YOY Link] Rotation cleanup error (non-fatal):", _graceErr.message);
                }
              }, 2000);
              logger.debug(`[YOY Link] Room token rotated on registration: ${_oldToken.substring(0, 6)}... → ${_freshToken.substring(0, 6)}...`);
            } catch (_rotErr) {
              logger.debug("[YOY Link] Token rotation error (non-fatal):", _rotErr.message);
            }
  };

  /** Returning device presenting its stored dev token (byte-verbatim body). */
  YOYLinkHandler.prototype._refreshReturningDevice = function(msg, token, session, devToken, now) {
        // Returning device sending its stored dev token — update lastSeen
        const device = this.registeredDevices.find((d) => d.inviteCode === devToken || d.id === devToken);
        if (device && device.token === token) {
          device.lastSeen = now;
          if (msg.deviceName && device.deviceName === "Unknown Device") device.deviceName = msg.deviceName;
          session.deviceId = device.id;
          this._saveToken();
          logger.debug(`[YOY Link] Returning device: ${device.deviceName}`);
        } else {
          logger.debug(`[YOY Link] ⚠️ Unknown dev token on room ${token.substring(0, 6)}... — ignored`);
        }
  };

  /**
   * Echo/dedupe/security/ack gate for phone messages.
   * Returns null when the message must be dropped — the former bare
   * `return;` statements are preserved as `return null;` (same control flow).
   */
  YOYLinkHandler.prototype._gatePhoneMessage = function(msg, token) {
      if (msg.from_desktop || msg.from === "desktop") return null; // ignore desktop echoes
      // [W339 2026-11-07] id-based dedupe: the phone now retries a message until
      // it is acked, so the same msg.id can arrive more than once. Without this
      // a retry would run the whole AI turn twice.
      try {
        if (!this._recentMsgIds) this._recentMsgIds = new Set();
        const _mid = msg.id ? String(msg.id) : "";
        if (_mid) {
          if (this._recentMsgIds.has(_mid)) {
            logger.debug("[YOY Link] W339 duplicate msg.id ignored:", _mid);
            return null;
          }
          this._recentMsgIds.add(_mid);
          if (this._recentMsgIds.size > 600) {
            let _i = 0;
            for (const _v of this._recentMsgIds) {
              if (_i++ >= 300) break;
              this._recentMsgIds.delete(_v);
            }
          }
        }
      } catch (_w339) { logError('recent_msg_ids_evict', _w339); }


      const device = this.registeredDevices.find((d) => d.token === token);

      // Security gate: registered devices present → this room must be one of them
      if (this.registeredDevices.length > 0 && !device) {
        logger.debug(`[YOY Link] Message from unregistered room ${token.substring(0, 6)}... — blocked`);
        return null;
      }

      if (device) {
        device.lastSeen = Date.now();
        this._saveToken();
      }
      // [W340 2026-11-07] text-message delivery ack — W339's client retries a
      // text msg until it is acked by id, but only MEDIA msgs were acked (W290
      // _ingestPhoneMedia). Unacked text = infinite 8s retry + permanently
      // pending bubble on the phone. Ack here — AFTER the dedupe + security
      // gate, so only real accepted messages confirm; ack is idempotent on the
      // client (drop-pending / clear-timer are no-ops for unknown ids).
      try { this._sendPhoneAck(token, msg.id); } catch (_w340) { logError('phone_ack_send', _w340); }


      const deviceId = device ? device.id : token;
      const devState = this._getDeviceState(deviceId);
      devState.lastPhoneActivityAt = Date.now();

      const msgText = msg.text || "";
      if (msgText && this.recentlySentTexts.has(msgText)) {
        logger.debug("[YOY Link] Echo detected, ignoring:", msgText.substring(0, 40));
        return null;
      }

      logger.debug(`[YOY Link] Message from ${device ? device.deviceName : "phone"}: ${msgText.substring(0, 50)}`);
      return { device, deviceId, devState, msgText };
  };

  /** Session-file tracking + location/session-file context (byte-verbatim body). */
  YOYLinkHandler.prototype._buildPhoneMessageText = function(msg, devState) {
      // ── Per-device session file tracking ────────────────────────────────
      if (msg.media?.name) {
        devState.currentSessionFile = msg.media.name;
        devState.sessionFileTimestamp = Date.now();
        devState.sessionFileUsed = false;
        logger.debug("[YOY Link] Session file set:", devState.currentSessionFile);

        const isImage = msg.media.type === "image" || (msg.media.mime || "").startsWith("image/");
        if (isImage && (msg.media.data || msg.media.url)) {
          devState.phoneImageCache = {
            url: msg.media.data || msg.media.url,
            name: msg.media.name || "phone-image.jpg",
            mime: msg.media.mime || msg.media.mimeType || "image/jpeg",
            size: msg.media.size || 0,
            cachedAt: Date.now(),
          };
          logger.debug("[YOY Link] Phone image cached:", devState.phoneImageCache.name);
        }
      }

      // ── Build message text ───────────────────────────────────────────────
      let messageText = msg.text || "";

      // [2026-11-05 Boss directive] Auto-injection REMOVED. The old code
      // synthesised an English "look at this image / generate cartoon" prompt
      // for every caption-less image, which self-looped: generated image ->
      // auto-display push to Chat Link -> injected prompt -> cartoon again.
      // Images now arrive with NO synthetic text; the AI responds only when
      // the user actually types something.

      if (msg.location?.display) {
        const loc = msg.location;
        const parts = [loc.display];
        if (loc.country && !loc.display.includes(loc.country)) parts.push(loc.country);
        const locContext = `[User location: ${parts.join(", ")}]`;
        messageText = locContext + (messageText ? "\n" + messageText : "");
      }

      const _msgLower = (messageText || "").toLowerCase();
      const _msgRefersToFile =
        devState.currentSessionFile &&
        (_msgLower.includes("the file") ||
          _msgLower.includes("this file") ||
          _msgLower.includes("the image") ||
          _msgLower.includes("this image") ||
          _msgLower.includes("the photo") ||
          _msgLower.includes("the document") ||
          _msgLower.includes("this document"));

      if (!msg.media && devState.currentSessionFile && (!devState.sessionFileUsed || _msgRefersToFile)) {
        devState.sessionFileUsed = true;
        const fileCtx = `[Phone session — working file: ${devState.currentSessionFile}]`;
        messageText = fileCtx + (messageText ? "\n" + messageText : "");
        logger.debug("[YOY Link] Session file context injected:", fileCtx);
      }
      return messageText;
  };

  /** Relay attachment list incl. cached-image re-attach (byte-verbatim body). */
  YOYLinkHandler.prototype._buildPhoneAttachments = function(msg, devState, messageText, _savedMediaPath) {
      // ── Build relay attachments ──────────────────────────────────────────
      let attachments = [];
      if (msg.media) {
        attachments = [
          {
            type: msg.media.type || "file",
            url: msg.media.data || msg.media.url || "",
            name: msg.media.name || "attachment",
            size: msg.media.size || 0,
            sizeBytes: msg.media.size || 0,
            mimeType: msg.media.mime || msg.media.mimeType || "",
          },
        ];
        if (_savedMediaPath) Object.assign(attachments[0], { localPath: _savedMediaPath, savedToDisk: true });
        logger.debug("[YOY Link] Attachment:", msg.media.type || "file", "—", msg.media.name || "attachment", _savedMediaPath ? ("-> " + _savedMediaPath) : "(not persisted)");
      }

      // Re-attach cached phone image on follow-up edit requests
      if (!msg.media && devState.phoneImageCache && devState.currentSessionFile) {
        const cacheAge = Date.now() - devState.phoneImageCache.cachedAt;
        const isImageFollowUp =
          /\b(edit|change|background|marble|poster|generate|create|transform|filter|style|colou|color|lighten|darken|remove background|replace background|redraw|cartoon|illustrat|make it|version|similar image|the image|this image|the photo|this photo)\b/i.test(
            messageText,
          );
        if (cacheAge < CACHE_TTL_MS && isImageFollowUp) {
          attachments = [
            {
              type: "image",
              url: devState.phoneImageCache.url,
              name: devState.phoneImageCache.name,
              size: devState.phoneImageCache.size,
              sizeBytes: devState.phoneImageCache.size,
              mimeType: devState.phoneImageCache.mime,
            },
          ];
          logger.debug("[YOY Link] Re-attached cached phone image:", devState.phoneImageCache.name);
        }
      }
      return attachments;
  };



  applyYoyLinkTopicsBridge(YOYLinkHandler);
}

module.exports = { applyYoyLinkDeviceMethods };
