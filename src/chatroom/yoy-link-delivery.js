// yoy-link-delivery.js — CONFIRMED delivery for desktop→phone control frames.
//
// WHY (R5 root cause, 2026-10-24, mission m-chatlink-rnd-20261024):
//   relay.yoyai.io /api/send/<token> answers HTTP 200 {"sent":0,"phones":0}
//   for ANY token — verified live: a deliberately garbage token also returns 200.
//   So a POST that reached ZERO phones is byte-identical to success. Desktop
//   ignored the response body entirely (fetch().catch() only catches the
//   transport error), therefore a dropped control frame was invisible.
//
//   Live chain that broke (E2E reproduction, 2026-10-24 03:40Z):
//     phone scans QR -> device_hello -> desktop registers (new_device_registered OK)
//     -> desktop mints fresh token (token = fresh at L356) -> posts token_rotated
//        to the OLD room -> phone must follow to the new room
//     -> desktop posts registered_ok to the NEW room
//     If token_rotated never lands, the phone stays in the old room, so
//     registered_ok reports sent:0 — silently discarded — and the phone sits on
//     the connection gate forever. That is exactly Boss's "掃完碼冇下文".
//
// FIX: re-post until the relay reports sent >= 1, then give up LOUDLY (warn,
// which is always visible in main.log — logger.debug is silent by default).
//
// FIX 2 (2026-10-24 18:35, P5 flakiness measured live: 1 of 3 runs passed):
//   Even with sent>=1 retries, registration stayed non-deterministic because the
//   PHONE is still migrating rooms when registered_ok is posted: the relay can
//   answer sent:1 for a room whose only member is the desktop session, so the
//   "confirmed" frame never actually reaches a phone. Two hard guards live here —
//   both inside this (unpinned) module so no byte-pinned file is touched:
//     1. requirePhones — for handshake frames, sent>=1 without phones>=1 is NOT
//        success, so the retry loop keeps going instead of declaring victory.
//     2. REPEAT waves — handshake frames are re-posted at +1.5s / +3.5s / +6s
//        after the loop, idempotent on the phone side (registered_ok just re-sets
//        yoy-registered=1 and re-dismisses the gate), so a late-migrating phone
//        still receives it. This is what makes pairing deterministic, not ~50%.

const logger = require("../runtime/logger.js");

const RELAY_BASE = "https://relay.yoyai.io/api/send/";

// Handshake frames: must actually reach a phone AND survive room migration.
const HANDSHAKE_TYPES = new Set(["registered_ok", "token_rotated"]);
// Only registered_ok is safe to repeat blindly: re-receiving it just re-sets
// yoy-registered=1 and re-dismisses the gate. token_rotated repeats would cause
// extra WS reconnect churn, so that one repeats ONLY after a failed loop.
const REPEAT_TYPES = new Set(["registered_ok"]);
const REPEAT_WAVES_MS = [1500, 3500, 6000];

/**
 * Wrap a control payload in the envelope the relay+phone actually understand.
 *
 * WHY (2026-10-24, second root cause of "掃完碼冇下文"):
 *   relay /api/send rewraps EVERY POST body as {type:'message', from:'desktop',
 *   text:<body>}. A control frame posted BARE therefore reaches the phone with
 *   type 'message', so chat.js's `if (msg.type === "registered_ok")` branch never
 *   runs and the connection gate never opens. token_rotated / topics_snapshot
 *   already shipped {text: JSON of {yoyControl:true,...}}; registered_ok did not.
 *   Live relay probe 2026-10-24: bare POST -> phone flag stays null,
 *   enveloped POST -> flag flips to "1".
 *
 * String payloads are passed through untouched (callers that already built the
 * envelope), so this is safe for token_rotated.
 */
function controlEnvelope(payload) {
  if (typeof payload === "string") return payload;
  return JSON.stringify({
    text: JSON.stringify({ yoyControl: true, ...payload }),
  });
}

/** Single POST to the relay room. Returns {sent, phones} (-1 when field absent). */
async function postOnce(roomToken, body) {
  const res = await fetch(RELAY_BASE + roomToken, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    signal: AbortSignal.timeout(6000),
  });
  const json = await res.json().catch(() => ({}));
  return {
    sent: typeof json.sent === "number" ? json.sent : -1,
    phones: typeof json.phones === "number" ? json.phones : -1,
  };
}

/**
 * Fire-and-forget re-posts for handshake frames. Harmless when the phone already
 * has the frame (phone handlers are idempotent); decisive when it does not.
 */
function scheduleRepeatWaves(roomToken, body, tag, room) {
  for (const ms of REPEAT_WAVES_MS) {
    const t = setTimeout(async () => {
      try {
        const r = await postOnce(roomToken, body);
        if (r.sent >= 1) {
          logger.warn(
            `[YOY Link] ${tag} repeat(+${ms}ms) delivered (sent=${r.sent}, phones=${r.phones}, room ${room}...)`,
          );
        }
      } catch (e) {
        logger.warn(`[YOY Link] ${tag} repeat(+${ms}ms) POST error: ${e.message}`);
      }
    }, ms);
    if (t && typeof t.unref === "function") t.unref(); // never hold the process open
  }
}

/**
 * POST a control frame to a relay room and verify the relay actually fanned it
 * out to at least one phone.
 *
 * @param {string} roomToken  relay room token
 * @param {object|string} payload  control frame (object is JSON-stringified)
 * @param {string} label      human label for logs (e.g. "token_rotated")
 * @param {{attempts?:number, delayMs?:number, requirePhones?:boolean}} [opts]
 *        requirePhones — treat sent>=1 with phones<1 as NOT delivered
 * @returns {Promise<{ok:boolean, sent:number, phones?:number, attempts:number}>}
 */
async function deliverConfirmed(roomToken, payload, label, opts = {}) {
  const attempts = Math.max(1, opts.attempts || 4);
  const delayMs = opts.delayMs || 400;
  const body = controlEnvelope(payload);
  // String payloads (token_rotated ships a pre-built envelope) fall back to the label.
  const type = (payload && payload.type) || (typeof payload === "string" ? label : null) || null;
  const tag = label || type || "frame";
  const room = String(roomToken || "").substring(0, 6);
  // Handshake frames must reach a phone, not just "a room that accepted the POST".
  const requirePhones = opts.requirePhones !== undefined ? !!opts.requirePhones : HANDSHAKE_TYPES.has(type);
  let lastSent = -1;
  let lastPhones = -1;

  for (let i = 0; i < attempts; i++) {
    try {
      const r = await postOnce(roomToken, body);
      lastSent = r.sent;
      lastPhones = r.phones;
      // -1 = relay did not report a phone count at all; trust sent in that case.
      const reachedPhone = lastSent >= 1 && (!requirePhones || lastPhones >= 1 || lastPhones === -1);
      if (reachedPhone) {
        logger.warn(
          `[YOY Link] ${tag} delivered (sent=${lastSent}, phones=${lastPhones}, attempt ${i + 1}, room ${room}...)`,
        );
        if (REPEAT_TYPES.has(type)) scheduleRepeatWaves(roomToken, body, tag, room);
        return { ok: true, sent: lastSent, phones: lastPhones, attempts: i + 1 };
      }
    } catch (e) {
      logger.warn(`[YOY Link] ${tag} POST error (attempt ${i + 1}): ${e.message}`);
    }
    if (i < attempts - 1) {
      await new Promise((r) => setTimeout(r, delayMs * (i + 1)));
    }
  }

  logger.warn(
    `[YOY Link] WARN ${tag} NOT delivered after ${attempts} attempts ` +
      `(sent=${lastSent}, phones=${lastPhones}, room ${room}...) — scheduling late re-post waves`,
  );
  // The phone may still be migrating rooms — keep trying after the loop bails.
  if (HANDSHAKE_TYPES.has(type)) scheduleRepeatWaves(roomToken, body, tag, room);
  return { ok: false, sent: lastSent, phones: lastPhones, attempts };
}

module.exports = { deliverConfirmed, controlEnvelope, RELAY_BASE };
