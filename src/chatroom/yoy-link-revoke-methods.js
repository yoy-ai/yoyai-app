// yoy-link-revoke-methods.js - [W310 u3] "Revoke all invites" panic button
// Created 2026-11-02. Why a mixin: same lesson as W290/W292/W308/u1 — the r38
// byte-verbatim pin forbids editing pinned files inline (device-methods owns
// the pendingInvites lifecycle); revoke wiring goes in its own prototype
// decorator, chatroom house style.
//
// What revokeAllInvites() does (UI: Security options → amber button):
//   1. closes every pending invite's relay WS session + blocks its reconnect
//      timer (same flags as removeDevice) — invite rooms die NOW;
//   2. clears pendingInvites + persists (desktop-side W301 gate: a phone
//      re-scanning the dead QR gets pairing_expired, never registers);
//   3. rotates the room-token master secret (RoomToken.rotateSecret, u2) —
//      every HMAC invite room minted under the old secret stops verifying;
//      stale invite URLs become dead links even if leaked.
//
// Why registered devices keep working: device tokens are matched by STRING
// (registeredDevices.some(d => d.token === token)) — never re-verified
// against the master secret — and the relay treats tokens as opaque, so
// rotation cannot break a live pairing. Relay-side inv_h_ invite hashes
// (u1) self-expire in 15 min; a leaked code hitting a dead room joins an
// empty relay room the desktop never re-arms (pendingInvites is empty) —
// it times out with zero data. Honest, no false promises.
//
// Pairing-success toast: deliberately NOT added here. The single path is
// device-methods _emitStatus("new_device_registered") → renderer
// updateYOYLinkPhoneStatus → _onNewDeviceRegistered() (specific toast with
// device name/location/platform). An earlier draft of this file decorated
// _saveToken to emit a second "yoy-link-pairing-success" channel — that was
// a dead channel + double-toast regression risk; removed. The single-path
// is pinned by w310-revoke-button.test.js instead.

const RoomToken = require("./yoy-link-room-token.js");
const logger = require("../runtime/logger.js");

function applyYoyLinkRevokeMethods(YOYLinkHandler, deps = {}) {
  if (typeof YOYLinkHandler.prototype.revokeAllInvites === "function") {
    return; // idempotent — double-apply guard
  }

  YOYLinkHandler.prototype.revokeAllInvites = function () {
    const before = this.pendingInvites ? this.pendingInvites.length : 0;
    const tokens = new Set(
      (this.pendingInvites || []).map((i) => i && i.deviceToken).filter(Boolean),
    );

    // Kill every pending invite room session (invite URL → dead room).
    // Same flags as removeDevice: _removed blocks reconnect timers.
    for (const token of tokens) {
      const session = this.deviceSessions && this.deviceSessions.get(token);
      if (session) {
        session._removed = true;
        if (session.reconnectTimer) {
          clearTimeout(session.reconnectTimer);
          session.reconnectTimer = null;
        }
      }
      if (typeof this._closeDeviceSession === "function") {
        this._closeDeviceSession(token);
      }
      if (this.deviceSessions) this.deviceSessions.delete(token);
    }

    // Clear list + rotate secret, then persist BOTH in one save.
    this.pendingInvites = [];
    const rotation = RoomToken.rotateSecret();
    let secretRotated = false;
    if (rotation && rotation.secret) {
      this._roomTokenSecret = rotation.secret;
      secretRotated = true;
    }
    if (typeof this._saveToken === "function") this._saveToken();

    if (typeof this._emitStatus === "function") this._emitStatus("revoked_invites");
    logger.warn(
      `[YOY Link] [W310 u3] Revoked ${before} invite(s)` +
        (secretRotated ? " + rotated room-token secret" : " (secret rotation FAILED — see W310 u2)") +
        ` — pending invite QRs are now dead links; registered devices unaffected`,
    );
    return { revoked: before, secretRotated };
  };
}

module.exports = { applyYoyLinkRevokeMethods };
