/**
 * yoy-link-registration-gate.js — W297 (2026-11-01, m-chatlink D20-h follow-up)
 *
 * SECURITY DEFECT FOUND BY REAL-APP NEGATIVE TESTING
 * --------------------------------------------------
 * Evidence: evidence/W297/w297-d20h-invite-negative.json, case T3-tampered-invite.
 * The phone presented a TAMPERED invite code. The desktop did the right thing —
 * it answered `pairing_expired` and registered nothing (device delta = 0) — but
 * the socket stayed OPEN and the phone kept receiving desktop data:
 *   settings-sync  {thinkDepth, contextProfile, speechLang, aiResponseLang}
 *   topics_snapshot{topic names + message counts}
 * and an explicit `{type:"request_history"}` pull was answered with the last
 * messages of the conversation.
 *
 * Root cause: every data push and every inbound data request was keyed on the
 * ROOM TOKEN, never on registration. Holding an invite URL (screenshot, forwarded
 * link, clipboard — exactly the asset token rotation exists to defend against) was
 * therefore enough to read conversation history without ever pairing.
 *
 * WHY THIS FILE EXISTS INSTEAD OF AN INLINE PATCH
 * -----------------------------------------------
 * yoy-link-device-methods.js is a byte-verbatim split pinned by
 * r38-yoy-link-device-split (G8) and already sits at 40,873B against a 40,960B
 * red line (G5) — 87 bytes of headroom. Any inline guard trips G5 and needs a
 * pin-zone amendment. A wrapper mixin adds bytes to the head file only (which has
 * ~6KB of headroom) and leaves the pinned part byte-identical, so both structural
 * tests stay green without weakening the pin.
 *
 * WHAT IT GATES (defence in depth — the transport-level bearer is not enough)
 *   1. _pushTopicsSnapshot  → topic names/counts never leave to an unregistered room
 *   2. request_history      → the history pull is refused outright
 *   3. settings-sync (phone)→ an unregistered room cannot rewrite desktop settings
 *   4. device_hello rejected(unknown/expired invite) → room is evicted (900ms grace
 *      so the pairing_expired POST can flush), instead of lingering as a live
 *      subscriber to every future desktop push.
 * The matching _pushHistoryToDevice / _pushSettingsToDevice guards live directly in
 * yoy-link.js (head file, room to spare).
 */

"use strict";

function applyYoyLinkRegistrationGate(YOYLinkHandler, deps) {
  const logger = deps.logger;

  const isRegistered = (handler, token) => (handler.registeredDevices || []).some((d) => d.token === token);

  const shortTok = (token) => String(token || "").substring(0, 6);

  // ── dead-socket delivery trail (W1110-A129, 2026-11-10) ──────────────────
  // Both realtime loops below gate on readyState === 1, but a relay socket can
  // die BETWEEN that check and send(): half-open TCP after a laptop sleep, a
  // relay restart, or an RST that arrives mid-frame. The frame is then dropped
  // with no signal anywhere — the phone renders a truncated AI answer or no
  // typing indicator, and "the relay produced nothing" looks EXACTLY the same
  // as "the frame died in transit", so there was no way to tell them apart.
  //
  // Contract: delivery must stay non-fatal (a dead phone may never break the
  // desktop push path), so nothing here retries, rethrows or blocks. It only
  // tells — bounded (6 lines/process), deduped per (kind, room, code) so a
  // broadcast loop cannot storm the log, and it records only err.code/err.name
  // (never err.message, which carries socket URLs and peer addresses).
  let sendTrailLines = 0;
  let sendTrailFailures = 0;
  const seenSendFailures = new Set();
  const SEND_TRAIL_MAX_LINES = 6;

  const noteSendFailure = (handler, token, session, kind, err) => {
    try {
      const code = String((err && (err.code || err.name)) || "Error").slice(0, 40);
      if (session) session._lastSendFailure = { kind, code, at: Date.now() };
      const key = `${kind}:${shortTok(token)}:${code}`;
      if (seenSendFailures.has(key) || sendTrailLines >= SEND_TRAIL_MAX_LINES) return;
      seenSendFailures.add(key);
      sendTrailLines += 1;
      // readyState is re-read at the CATCH site, not the loop guard: the socket can
      // die between `readyState === 1` and send(), and that transition ("still open
      // on paper, already gone in fact") is the whole diagnosis.
      const rs = session && session.ws ? session.ws.readyState : "none";
      logger.warn(
        `[YOY Link] frame DROPPED — ${kind} frame send FAILED on a half-open socket (${shortTok(token)}... readyState=${rs} code=${code}); room still reads as connected but is no longer receiving`,
      );
    } catch (_e) {
      sendTrailFailures += 1; // telemetry of telemetry — count it, never rethrow
      if (handler) handler._sendTrailFailures = sendTrailFailures;
    }
  };

  // Episode release. The dedupe set above lives for the whole process, so without
  // this a room that recovered and then died AGAIN with the same code would stay
  // silent for ever — exactly the "phone froze mid-answer and nothing was logged"
  // case this trail exists to answer. One delivered frame ends that room's
  // episode, so the next drop warns again (the 6-line cap still holds globally).
  const clearSendEpisode = (token) => {
    const room = shortTok(token);
    for (const key of Array.from(seenSendFailures)) {
      if (key.split(":")[1] === room) seenSendFailures.delete(key);
    }
  };

  // A hello will be accepted only if its invite is still a live pending invite for
  // THIS room, or the invite was already consumed by a device on this room
  // (returning device). Mirrors the acceptance conditions in the pinned handler.
  const willAcceptHello = (handler, msg, token) => {
    const code = msg.invite;
    const live = (handler.pendingInvites || []).some(
      (i) => i.code === code && i.deviceToken === token && i.expiresAt > Date.now(),
    );
    if (live) return true;
    return (handler.registeredDevices || []).some((d) => d.inviteCode === code && d.token === token);
  };

  const origHandleDeviceMessage = YOYLinkHandler.prototype._handleDeviceMessage;
  const origPushTopicsSnapshot = YOYLinkHandler.prototype._pushTopicsSnapshot;

  YOYLinkHandler.prototype._isRegisteredRoom = function (token) {
    return isRegistered(this, token);
  };

  /**
   * Tear down a room that proved it was never invited. Deferred so the preceding
   * pairing_expired POST has time to reach the relay.
   */
  YOYLinkHandler.prototype._evictUnregisteredRoom = function (token) {
    setTimeout(() => {
      try {
        if (isRegistered(this, token)) return; // raced into registration — leave it alone
        this._closeDeviceSession(token);
        this.deviceSessions.delete(token);
        if (typeof this._notifyRelayDeviceRemoved === "function") {
          this._notifyRelayDeviceRemoved(token);
        }
        logger.debug(`[YOY Link] Unregistered room evicted after pairing_expired (${shortTok(token)}...)`);
      } catch (err) {
        logger.debug("[YOY Link] Unregistered-room evict error (non-fatal):", err.message);
      }
    }, 900);
  };

  YOYLinkHandler.prototype._pushTopicsSnapshot = function (targetToken) {
    if (targetToken && !isRegistered(this, targetToken)) {
      logger.debug(`[YOY Link] Topics snapshot BLOCKED — room not registered (${shortTok(targetToken)}...)`);
      return;
    }
    return origPushTopicsSnapshot.call(this, targetToken);
  };

  // ── realtime frames: typing + AI stream chunks are conversation content ──
  // W298 (2026-11-01): both loops broadcast to EVERY deviceSessions entry, so a
  // room minted by an unscanned/leaked invite (never in registeredDevices) kept
  // receiving the live AI answer token by token. Filter on registration, not on
  // the token, because the invite token is exactly the asset an attacker holds.
  const origSendTyping = YOYLinkHandler.prototype.sendTyping;
  const origFlushStreamBuf = YOYLinkHandler.prototype._flushStreamBuf;

  YOYLinkHandler.prototype._registeredSessions = function () {
    const out = [];
    for (const [token, session] of this.deviceSessions.entries()) {
      if (isRegistered(this, token)) out.push([token, session]);
    }
    return out;
  };

  /**
   * Per-kind, per-room frame-send ledger. The trail line above is bounded and
   * deduped, so it answers "did a frame die?" but never "how many, and which room
   * is deaf right now?" — this is the machine-readable half of W1110-A129, kept
   * silent on purpose (the trail owns the single warn per episode) and allocated
   * only on the first real failure so a healthy link pays nothing.
   */
  YOYLinkHandler.prototype._noteFrameSendFailure = function (kind, token, session) {
    const stats = (this._linkFrameSendFailures = this._linkFrameSendFailures || {
      typing: 0,
      stream: 0,
      rooms: 0,
      lastRoom: "",
    });
    if (kind === "typing" || kind === "stream") stats[kind] += 1;
    stats.lastRoom = shortTok(token);
    if (session && !session._frameSendFailed) {
      session._frameSendFailed = true;
      stats.rooms += 1;
    }
    return stats;
  };

  YOYLinkHandler.prototype.sendTyping = function () {
    const frame = JSON.stringify({ type: "typing", timestamp: Date.now() });
    let blocked = 0;
    let sendFailures = 0;
    let typingSendFailures = 0;
    for (const [token, session] of this.deviceSessions.entries()) {
      if (!isRegistered(this, token)) { blocked++; continue; }
      if (session.ws && session.ws.readyState === 1) {
        try {
          session.ws.send(frame);
          if (session._frameSendFailed) {
            session._frameSendFailed = false;
            clearSendEpisode(token);
          }
        } catch (err) {
          sendFailures += 1;
          noteSendFailure(this, token, session, "typing", err);
          typingSendFailures += 1;
          this._noteFrameSendFailure("typing", token, session);
        }
      }
    }
    if (sendFailures > 0) this._sendFailures = (this._sendFailures || 0) + sendFailures;
    if (blocked > 0) {
      logger.debug(`[YOY Link] typing frame withheld from ${blocked} unregistered room(s)`);
    }
  };

  YOYLinkHandler.prototype._flushStreamBuf = function (opts) {
    const buf = this._streamBuf || "";
    this._streamBuf = "";
    if (!buf && !opts.done && !opts.reset && !opts.isFirst) return;
    const payload = JSON.stringify({
      type: "stream",
      text: buf,
      isFirst: !!opts.isFirst,
      done: !!opts.done,
      reset: !!opts.reset,
      streamId: opts.streamId || null,
      timestamp: Date.now(),
    });
    let sendFailures = 0;
    let streamSendFailures = 0;
    for (const [token, session] of this.deviceSessions.entries()) {
      if (!isRegistered(this, token)) continue;
      if (session.ws && session.ws.readyState === 1) {
        try {
          session.ws.send(payload);
          if (session._frameSendFailed) {
            session._frameSendFailed = false;
            clearSendEpisode(token);
          }
        } catch (err) {
          sendFailures += 1;
          noteSendFailure(this, token, session, "stream", err);
          streamSendFailures += 1;
          this._noteFrameSendFailure("stream", token, session);
          // [W1110-A132] bridge: this clone REPLACES the head-file _flushStreamBuf
          // (gate applied last), so the head recorder only sees failures through
          // this static. Optional-call — a partial load must never break broadcast.
          const recordStreamFlushFailure = YOYLinkHandler.__recordStreamFlushFailure;
          if (typeof recordStreamFlushFailure === "function") recordStreamFlushFailure();
        }
      }
    }
    if (sendFailures > 0) this._sendFailures = (this._sendFailures || 0) + sendFailures;
    return sendFailures;
  };

  YOYLinkHandler.prototype._handleDeviceMessage = async function (msg, token, session) {
    const isHello = msg.type === "device_hello" || msg.type === "hello";
    const hasInvite = isHello && !!msg.invite;
    const accepted = hasInvite ? willAcceptHello(this, msg, token) : true;

    // ── inbound data requests must prove registration ──────────────────────
    if (msg.type === "request_history" && !isRegistered(this, token)) {
      logger.warn(`[YOY Link] ⛔ request_history from UNREGISTERED room ${shortTok(token)}... — refused`);
      return;
    }
    if (msg.type === "settings-sync" && msg.from === "phone" && !isRegistered(this, token)) {
      logger.warn(`[YOY Link] ⛔ settings-sync from UNREGISTERED room ${shortTok(token)}... — refused`);
      return;
    }

    const result = await origHandleDeviceMessage.call(this, msg, token, session);

    // ── a rejected hello must not leave a live subscriber behind ────────────
    if (hasInvite && !accepted) this._evictUnregisteredRoom(token);

    return result;
  };
}

module.exports = { applyYoyLinkRegistrationGate };
