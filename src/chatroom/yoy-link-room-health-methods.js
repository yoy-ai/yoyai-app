// yoy-link-room-health-methods.js — [#1249] decorator mixin: phone reconnect
// clears the dead-room circuit breaker.
//
// WHY a decorator (house pattern, cf. yoy-link-eyevue-methods.js):
//   yoy-link-device-methods.js is BYTE-VERBATIM pinned by r38 G8 — it cannot
//   be edited inline. The eyevue mixin established the alternative: wrap
//   YOYLinkHandler.prototype._handleDeviceMessage and observe relay status
//   events as they flow past, then always pass through unchanged.
//
// WHAT THIS OBSERVES
//   msg.type === "status" carries relay presence events. Two of them prove a
//   phone is back in the room:
//     - event "connected" + phones_online > 0 (presence snapshot on WS (re)connect)
//     - event "phone_connected" (phone joined)
//   Either one retires any accumulated dead-room state for that token, so
//   send() output resumes immediately (issue #1249: a dead room must not stay
//   dead after the phone returns).

const logger = require("../runtime/logger.js");

function applyYoyLinkRoomHealthMethods(YOYLinkHandler) {
  if (!YOYLinkHandler || typeof YOYLinkHandler !== "function") return;
  if (YOYLinkHandler.prototype._roomHealthWired) return; // idempotent
  YOYLinkHandler.prototype._roomHealthWired = true;

  const _origHandle = YOYLinkHandler.prototype._handleDeviceMessage;
  if (typeof _origHandle !== "function") return;

  YOYLinkHandler.prototype._handleDeviceMessage = async function(msg, token, session) {
    try {
      if (msg && msg.type === "status" && this._roomHealth) {
        const phoneBack =
          (msg.event === "connected" && Number(msg.phones_online) > 0) ||
          msg.event === "phone_connected";
        if (phoneBack && this._roomHealth.markReconnected(token)) {
          logger.info(`[YOY Link] [#1249] Phone back online in room ${String(token || "").substring(0, 6)}... — dead-room circuit cleared, output resumes.`);
        }
      }
    } catch (e) {
      // Observation must never break message handling.
      logger.debug(`[YOY Link] [#1249] room-health observer skipped: ${e && e.message ? e.message : e}`);
    }
    return _origHandle.call(this, msg, token, session);
  };
}

module.exports = { applyYoyLinkRoomHealthMethods };
