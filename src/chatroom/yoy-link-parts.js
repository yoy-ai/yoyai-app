// [AME b1] yoy-link-parts.js — device family + history/push family carve from yoy-link.js (byte-verbatim)
// Zone1 136L sha c55e88fd2e8cd3b4 (generateDeviceInvite/removeDevice/_notifyRelayDeviceRemoved/getRegisteredDevices/disconnectDevice/removeKnownDevice/getKnownDevices)
// Zone2 192L sha 6369672978fc0ab9 (_loadHistoryFromDisk/_debounceSaveHistory/_addToHistory/_pushHistoryToDevice/_pushSettingsToDevice/_pushFullHistoryToPhone)
// Pattern: mixin class + defineProperty bind (class prototype methods are non-enumerable; Object.assign copies nothing).
const chatroomFs = require("./chatroom-fs");
const crypto = require("crypto");
const fs = require("fs");
const logger = require("../runtime/logger.js");
const { writeFileAtomicSync } = require("../runtime/util/atomic-write");
// MISSION-A follow-up (2026-11-13): byte budget for the DESKTOP history file.
// Until now the only bound was HISTORY_DESKTOP_LIMIT (100 messages) — and one
// message can carry a data-URI attachment, so the on-disk file had NO effective
// ceiling (100 x ~500KB media = ~50MB, re-serialized on every 2s debounce).
// Reuses the single cap implementation from runtime/history-cap.js rather than
// growing a fourth copy of the eviction rule.
const { capHistoryBytes } = require("../runtime/history-cap");
let getPath;
try {
  getPath = require("../runtime/paths").getPath;
} catch (e) {
  getPath = () => ".";
  // [W1109 diag] Without this the "history disappeared" class of bug was undiagnosable:
  // a failed paths require silently redirected storage to the CWD.
  logger.warn("[YOY Link] runtime/paths unavailable — history path falls back to \".\":", e.message);
}
let WebSocket;
try {
  const _ws = require("ws");
  WebSocket = _ws.WebSocket || _ws;
} catch (e) {
  WebSocket = globalThis.WebSocket;
  // [W1109 diag] Missing "ws" module used to swap in globalThis.WebSocket with zero
  // trace — relay connections then failed in ways nobody could attribute.
  logger.warn("[YOY Link] ws module unavailable — falling back to global WebSocket:", e.message);
}
const HISTORY_PUSH_LIMIT = 100;
const HISTORY_DESKTOP_LIMIT = 100;
// [HISTORY-RETENTION 2026-11-18] The on-disk transcript must outlive the 100-message
// push/render buffer. Before this, _addToHistory trimmed _chatHistory to 100 AND
// _debounceSaveHistory flushed that trimmed array straight back to disk — so every
// restart permanently destroyed everything older than message 100, and each stored
// reply was clipped at 1500 chars. Observed on the live profile: 100 entries on disk,
// 49 of them exactly 1500 bytes. Owner report: "restart 咗, chart history 唔係最新".
const HISTORY_ARCHIVE_LIMIT = 1200; // on-disk retention (independent of the buffer)
const HISTORY_TEXT_CAP = 6000; // per-message text kept in history (was 1500)
const MAX_DEVICES = 5;
const INVITE_TTL_MS = 15 * 60 * 1000;

class YOYLinkHandlerParts {
  generateDeviceInvite() {
    if (this.registeredDevices.length >= MAX_DEVICES) {
      return { error: "max_devices" };
    }

    // Fresh unique token for this device's relay room
    const deviceToken = this._generateToken();

    // Open dedicated WS for this room immediately
    // (desktop is already listening before phone scans QR — avoids race condition)
    this._connectDeviceSession(deviceToken, null); // deviceId null until registration

    // Single-use invite code
    const code = crypto.randomBytes(12).toString("base64url");
    const expiresAt = Date.now() + INVITE_TTL_MS;

    // Prune expired invites AND their orphan relay sockets before adding new one.
    // [W323 2026-11-06] Every abandoned "Add Device" tap used to leave a live
    // desktop WS + deviceSessions entry forever: invite expiry only trimmed the
    // array, never closed the socket. That is what made the relay accumulate
    // sockets until the room refused new devices.
    const _prunedSockets = this._pruneExpiredInviteSessions();
    if (_prunedSockets) {
      logger.debug(`[YOY Link] Pruned ${_prunedSockets} orphan invite session(s)`);
    }
    this.pendingInvites = this.pendingInvites.filter((i) => i.expiresAt > Date.now());
    this.pendingInvites.push({ code, deviceToken, expiresAt });
    this._saveToken();

    const url = `https://chat.yoyai.io/?room=${deviceToken}&invite=${code}&exp=${expiresAt}`;
    const _ttlMin = Math.round(INVITE_TTL_MS / 60000);
    logger.debug(`[YOY Link] Invite generated — room: ${deviceToken.substring(0, 6)}... (expires ${_ttlMin} min)`);
    return { code, url, expiresAt, deviceToken };
  }

  /**
   * [W323 2026-11-06] Close relay sessions for invites that expired unscanned.
   * A registered device is never touched — only orphan rooms whose invite died.
   * @returns {number} how many sessions were closed
   */
  _pruneExpiredInviteSessions() {
    const now = Date.now();
    const expired = (this.pendingInvites || []).filter((i) => !i || !(i.expiresAt > now));
    if (!expired.length) return 0;
    let closed = 0;
    for (const inv of expired) {
      const tok = inv && inv.deviceToken;
      if (!tok) continue;
      // Never evict a room that became a real registered device.
      if ((this.registeredDevices || []).some((d) => d && d.token === tok)) continue;
      const session = this.deviceSessions && this.deviceSessions.get(tok);
      if (!session) continue;
      session._removed = true;
      try {
        this._stopDevicePing(session);
      } catch (e) {
        logger.debug("[YOY Link] Prune ping-stop failed (session likely already gone):", e.message);
      }
      if (session.reconnectTimer) {
        clearTimeout(session.reconnectTimer);
        session.reconnectTimer = null;
      }
      if (session.ws) {
        try {
          session.ws.close();
        } catch (e) {
          logger.debug("[YOY Link] Prune WS close failed (orphan invite socket may linger):", e.message);
        }
        session.ws = null;
      }
      session.connected = false;
      this.deviceSessions.delete(tok);
      if (this._deviceSessionState) this._deviceSessionState.delete(tok);
      closed++;
    }
    return closed;
  }

  // Removed: forceRegisterConnectedDevices() — bypassed e2e connection gate (security bug)
  // Registration is ONLY valid when phone goes through Connection Gate + invite code flow.

  /**
   * Remove a registered device by id or inviteCode.
   * Closes its relay WS session and removes from registry.
   */
  removeDevice(deviceId) {
    const idx = this.registeredDevices.findIndex((d) => d.id === deviceId || d.inviteCode === deviceId);
    if (idx === -1) return false;

    const removed = this.registeredDevices.splice(idx, 1)[0];

    // Grab session reference BEFORE deleting from map
    const session = this.deviceSessions.get(removed.token);

    // Delete from map FIRST — prevents any in-flight reconnect timers from
    // re-registering this session after we close it
    this.deviceSessions.delete(removed.token);

    // Now kill the session directly using the grabbed reference
    if (session) {
      session._removed = true; // flag: blocks reconnect logic
      this._stopDevicePing(session);
      if (session.reconnectTimer) {
        clearTimeout(session.reconnectTimer);
        session.reconnectTimer = null;
      }
      if (session.ws) {
        try {
          session.ws.close();
        } catch (e) {
          logger.debug("[YOY Link] Remove-device WS close failed (socket may linger):", e.message);
        }
        session.ws = null;
      }
      session.connected = false;
    }

    // Clean up per-device state
    this._deviceSessionState.delete(removed.id);

    this._saveToken();
    logger.debug(`[YOY Link] Device removed: ${removed.deviceName} (room: ${removed.token.substring(0, 6)}...)`);

    // Notify relay to evict both sockets for this room (fire-and-forget)
    this._notifyRelayDeviceRemoved(removed.token);

    return true;
  }

  /**
   * Notify the relay to evict all sockets for a removed device room.
   * Fire-and-forget — local removal already done, this just keeps relay state clean.
   */
  _notifyRelayDeviceRemoved(token) {
    const relayBase = (this.relayUrl || "wss://relay.yoyai.io/ws")
      .replace(/^wss?:\/\//, "https://")
      .replace(/\/ws$/, "");

    const evict = (role) => {
      const url = `${relayBase}/api/room/${encodeURIComponent(token)}/device/${role}`;
      fetch(url, { method: "DELETE", signal: AbortSignal.timeout(15000) })
        .then((r) =>
          logger.debug(`[YOY Link] Relay evict ${role} → HTTP ${r.status} (room: ${token.substring(0, 6)}...)`),
        )
        .catch((e) => logger.debug(`[YOY Link] Relay evict ${role} skipped (non-fatal):`, e.message));
    };

    evict("phone");
    evict("desktop");
  }

  /**
   * Get all registered devices with live online status.
   */
  getRegisteredDevices() {
    return this.registeredDevices.map((d) => {
      const session = this.deviceSessions.get(d.token);
      const online = session ? session.phonesOnline > 0 : false;
      return { ...d, online };
    });
  }

  /**
   * Send relay disconnect command to a specific phone device.
   */
  disconnectDevice(deviceId) {
    const device = this.registeredDevices.find((d) => d.id === deviceId || d.inviteCode === deviceId);
    if (!device) return false;
    const session = this.deviceSessions.get(device.token);
    if (session?.ws && session.ws.readyState === WebSocket.OPEN) {
      try {
        session.ws.send(JSON.stringify({ type: "disconnect_device", deviceId: device.inviteCode }));
        return true;
      } catch (e) {
        return false;
      }
    }
    return false;
  }

  // Legacy stubs (backward compat)
  removeKnownDevice(deviceId) {
    return this.removeDevice(deviceId);
  }
  getKnownDevices() {
    return this.getRegisteredDevices();
  }
  _loadHistoryFromDisk() {
    try {
      if (this._historyPath && chatroomFs.existsSync(this._historyPath)) {
        const raw = chatroomFs.readFileSync(this._historyPath, "utf8");
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length) {
          // Restore the FULL archive, then hand the render/push buffer only its tail.
          this._chatArchive = parsed.slice(-HISTORY_ARCHIVE_LIMIT);
          this._chatHistory = this._chatArchive.slice(-HISTORY_DESKTOP_LIMIT);
          logger.debug(
            `[YOY Link] History restored: ${this._chatHistory.length} buffered / ${this._chatArchive.length} archived message(s)`
          );
        }
      }
    } catch (e) {
      logger.debug("[YOY Link] History restore error (non-fatal):", e.message);
    }
  }

  _debounceSaveHistory() {
    if (this._historySaveTimer) clearTimeout(this._historySaveTimer);
    this._historySaveTimer = setTimeout(() => {
      this._historySaveTimer = null;
      try {
        if (this._historyPath) {
          // Byte-cap the WRITE set (not just the count): media data-URIs make a
          // 100-message buffer tens of MB. capHistoryBytes evicts oldest-first
          // and never drops below MIN_KEEP, so the phone still restores context.
          // Persist the ARCHIVE (falls back to the buffer for callers that only set
          // _chatHistory, e.g. the history byte-cap unit tests).
          const _src = this._chatArchive && this._chatArchive.length ? this._chatArchive : this._chatHistory;
          let outMsgs = _src;
          try {
            const capped = capHistoryBytes(_src, undefined, { minKeep: 12 });
            if (capped && capped.evicted > 0) {
              outMsgs = capped.messages;
              if (this._chatArchive && this._chatArchive.length) this._chatArchive = outMsgs;
              else this._chatHistory = outMsgs;
              logger.warn(
                "[YOY Link] History byte-cap evicted " + capped.evicted +
                  " oldest message(s) to hold the desktop history budget (" +
                  capped.bytes + " bytes)"
              );
            }
          } catch (capE) {
            // Fail-open: a cap failure must never stop the save itself.
            logger.debug("[YOY Link] History byte-cap skipped (non-fatal):", capE && capE.message ? capE.message : capE);
          }
          writeFileAtomicSync(this._historyPath, JSON.stringify(outMsgs)); /* atomic [ame port 2026-11-01] */
        }
      } catch (e) {
        logger.debug("[YOY Link] History save error (non-fatal):", e.message);
      }
    }, 2000);
  }

  _addToHistory(role, text, media, topicId) {
    if (!text && !media) return;
    // [W4 2026-09-20 TOPIC-SCOPED-HISTORY] Stamp every entry with its topic so
    // phone pushes can filter per-topic (parity with desktop topic switching).
    // Fallback: current desktop active topic; "home" when topics system is off.
    let _topicId = topicId;
    if (!_topicId) {
      try {
        const relay = this.relay;
        _topicId = (relay && relay.topicManager && relay._activeTopicId) || "home";
      } catch (_e) {
        _topicId = "home";
        logger.debug("[YOY Link] Topic resolve failed — history entry stamped home:", _e.message);
      }
    }
    const entry = { role, text: text ? text.substring(0, HISTORY_TEXT_CAP) : "", ts: Date.now(), topicId: _topicId };
    // Store media in history:
    //   HTTPS URLs — always (just a ~100 char string)
    //   data URIs  — only if ≤ 500KB (desktop JSON file has no storage limit; phone renders directly)
    //   too-large data URIs — skip (phone will show placeholder text only)
    if (media?.url && typeof media.url === "string") {
      const isHttps = media.url.startsWith("http");
      const isSmallDataUri = media.url.startsWith("data:") && media.url.length <= 512000;
      if (isHttps || isSmallDataUri) {
        entry.media = { type: media.type || "image", url: media.url, name: media.name || "" };
      }
    }
    // Archive first (disk truth), then the bounded buffer (render/push).
    if (!Array.isArray(this._chatArchive)) this._chatArchive = this._chatHistory.slice();
    this._chatArchive.push(entry);
    if (this._chatArchive.length > HISTORY_ARCHIVE_LIMIT) {
      this._chatArchive = this._chatArchive.slice(-HISTORY_ARCHIVE_LIMIT);
    }
    this._chatHistory.push(entry);
    if (this._chatHistory.length > HISTORY_DESKTOP_LIMIT) {
      this._chatHistory = this._chatHistory.slice(-HISTORY_DESKTOP_LIMIT);
    }
    this._debounceSaveHistory();
  }

  /**
   * Push last HISTORY_PUSH_LIMIT (25) messages to a specific device room via HTTP POST.
   * Called on phone_connected so every device always gets recent history on reconnect.
   */
  _pushHistoryToDevice(token) {
    // [W297 FIX 2026-11-01 D20-h UNREGISTERED-ROOM-LEAK] Registration is the ONLY
    // thing that proves the holder of a room token was actually invited. Measured
    // on the real app (evidence/W297/w297-d20h-invite-negative.json, case T3):
    // a phone whose invite was TAMPERED got `pairing_expired` and never registered
    // (desktop device delta = 0) yet still received settings-sync AND a full
    // topics_snapshot — because every data push was keyed on the ROOM TOKEN, never
    // on registration. Anyone holding an invite URL (screenshot/forwarded link, the
    // exact asset rotation is meant to defend) could therefore pull conversation
    // history without ever pairing. Gate every push on registeredDevices.
    if (!this.registeredDevices.some((d) => d.token === token)) {
      logger.debug(`[YOY Link] History push BLOCKED — room not registered (${token.substring(0, 6)}...)`);
      return;
    }
    if (!this._chatHistory.length) {
      logger.debug("[YOY Link] History push skipped — buffer empty");
      return;
    }
    // [FIX M1 2026-09-17] Skip the HTTP POST when no phone is online in this room —
    // the POST was fired even with 0 receivers (wasted request; Cloudflare quota).
    const _sess = this.deviceSessions.get(token);
    if (!_sess || !(_sess.phonesOnline > 0)) {
      logger.debug(`[YOY Link] History push skipped — no phone online (${token.substring(0, 6)}...)`);
      return;
    }
    // Strip data URIs before pushing — Cloudflare Workers has ~1MB request limit.
    // Keep only HTTPS URLs (lightweight). Data URIs stored locally in desktop JSON are
    // fine on disk but would bloat the push payload and fail delivery.
    // [W4 2026-09-20 TOPIC-SCOPED-HISTORY] Filter to the phone's active topic so
    // switching topics on the phone shows THAT topic's history, not the global buffer.
    // Messages without topicId are legacy/global — only shown when viewing home.
    const _dev = this.registeredDevices.find((d) => d.token === token);
    const _devState = this._getDeviceState(_dev ? _dev.id : token);
    const phoneTopic = _devState?.phoneActiveTopicId || null;
    const _topicFilter = phoneTopic || "home";
    const _allMsgs = this._chatHistory.slice(-HISTORY_PUSH_LIMIT * 4);
    const _topicMsgs = _allMsgs.filter((m) => (m.topicId || "home") === _topicFilter);
    const _visible = _topicMsgs.slice(-HISTORY_PUSH_LIMIT);
    const messages = _visible.map((m) => {
      if (!m.media) return m;
      const url = m.media.url || "";
      if (url.startsWith("http")) return m; // HTTPS URL — keep as-is
      return { ...m, media: undefined }; // data URI — strip from push only (kept in local history)
    });
    const body = JSON.stringify({ type: "history", messages, timestamp: Date.now() });

    fetch(`https://relay.yoyai.io/api/send/${token}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      signal: AbortSignal.timeout(6000),
    })
      .then((r) => r.json())
      .then((d) => {
        logger.debug(
          `[YOY Link] History → ${token.substring(0, 6)}... → ${d.sent || 0} phone(s) (${messages.length} msgs)`,
        );
      })
      .catch((e) => {
        logger.debug(`[YOY Link] History HTTP push failed (${token.substring(0, 6)}...), trying WS:`, e.message);
        const session = this.deviceSessions.get(token);
        if (session?.ws && session.ws.readyState === WebSocket.OPEN) {
          try {
            session.ws.send(body);
            logger.debug("[YOY Link] History WS fallback sent");
          } catch (e2) {
            logger.debug("[YOY Link] History WS fallback failed:", e2.message);
          }
        }
      });
  }

  /**
   * Push desktop settings (think depth, language) to a connected phone.
   * Ensures phone UI stays in sync with desktop configuration.
   */
  _pushSettingsToDevice(token) {
    // [W297 FIX 2026-11-01 D20-h] Same unregistered-room leak as _pushHistoryToDevice:
    // settings (thinkDepth / contextProfile / speechLang / aiResponseLang) must never
    // reach a room that never completed registration.
    if (!this.registeredDevices.some((d) => d.token === token)) {
      logger.debug(`[YOY Link] Settings push BLOCKED — room not registered (${token.substring(0, 6)}...)`);
      return;
    }
    const settings = {};
    try {
      const config = this.relay?._loadConfig?.() || {};
      settings.thinkDepth = parseInt(config.think?.defaultDepth || "0", 10);
      settings.contextProfile = config.context?.profile || "balanced";
      settings.speechLang = config.tts?.language || config.speech?.language || "en";
      settings.aiResponseLang = config.personality?.language || "auto";
    } catch (e) {
      settings.thinkDepth = 0;
      settings.contextProfile = "balanced";
      settings.speechLang = "en";
      settings.aiResponseLang = "auto";
      // [W1109 diag] A failed config read used to silently push DESKTOP DEFAULTS
      // (depth 0 / balanced / en) to the phone — the phone then looked "reset" and
      // nobody could tell config was unreadable. Fail-open behaviour is unchanged.
      logger.warn("[YOY Link] Settings read failed — pushing DEFAULTS to phone (depth=0, balanced, en):", e.message);
    }
    this._lastSettings = settings;
    const body = JSON.stringify({ type: "settings-sync", settings, timestamp: Date.now() });
    const session = this.deviceSessions.get(token);
    if (session?.ws && session.ws.readyState === WebSocket.OPEN) {
      try {
        session.ws.send(body);
        logger.debug(
          "[YOY Link] Settings push → " +
            token.substring(0, 6) +
            "... (depth=" +
            settings.thinkDepth +
            ", lang=" +
            settings.speechLang +
            ")",
        );
      } catch (e) {
        logger.debug("[YOY Link] Settings push WS failed:", e.message);
      }
    }
  }

  /**
   * Push history to ALL connected device rooms (called by relay.js on AI response delivery).
   */
  _pushFullHistoryToPhone() {
    for (const token of this.deviceSessions.keys()) {
      this._pushHistoryToDevice(token);
    }
  }
}

module.exports = { YOYLinkHandlerParts };
