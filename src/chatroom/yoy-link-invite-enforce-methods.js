// yoy-link-invite-enforce-methods.js - [W310 u1] relay-side invite enforcement
// Created 2026-11-02. Why a mixin: same lesson as W290/W292/W308 — the r38
// byte-verbatim pin forbids editing pinned files inline; invite-mint wiring
// goes in its own prototype decorator, chatroom house style.
//
// What this adds: every minted device invite ALSO registers a one-time
// sha256(code) hash (+ exp) on the relay room via POST /api/invite/register.
// The relay then only accepts a phone WS join carrying ?ivk=<that hash>
// (phone computes the same sha256 — the CODE itself never goes on the URL).
// One-time burn + server-clock expiry + room-bind-after-first-join all live
// in the relay DO. W301 pendingInvites[].expiresAt stays the desktop-side
// authority; this is defense-in-depth: a stolen URL without the code can no
// longer join the room even before the desktop ever sees a hello.
//
// Soft-fail rule (W306 honesty, pairing can't break): if the relay is
// unreachable or rejects registration, pairing still works exactly as today
// (relay treats hash-less rooms as legacy open-join). We warn, never throw.

const crypto = require("crypto");
const logger = require("../runtime/logger.js");

const INVITE_ENFORCE_RELAY_BASE = "https://relay.yoyai.io";

function applyYoyLinkInviteEnforceMethods(YOYLinkHandler, deps = {}) {
  const _fetch =
    deps.fetch || ((url, opts = {}) => fetch(url, { ...opts, signal: opts.signal || AbortSignal.timeout(6000) }));
  const relayBase = deps.relayBase || INVITE_ENFORCE_RELAY_BASE;

  const orig = YOYLinkHandler.prototype.generateDeviceInvite;
  if (typeof orig !== "function") {
    logger.warn("[YOY Link] [W310] generateDeviceInvite missing — invite enforce mixin not applied");
    return;
  }

  YOYLinkHandler.prototype.generateDeviceInvite = function (...args) {
    const res = orig.apply(this, args);
    if (res && res.error) return res; // max_devices etc — nothing to register
    if (res && res.code && res.deviceToken && res.expiresAt) {
      const hash = crypto.createHash("sha256").update(String(res.code), "utf8").digest("hex");
      _fetch(`${relayBase}/api/invite/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room: res.deviceToken, hash, exp: res.expiresAt }),
      })
        .then((r) => {
          if (!r || !r.ok) {
            logger.warn(
              `[YOY Link] [W310] relay invite-hash registration rejected (status=${r && r.status}) — desktop-side W301 enforcement still active`,
            );
          }
        })
        .catch(() => {
          logger.warn(
            "[YOY Link] [W310] relay invite-hash registration unreachable — desktop-side W301 enforcement still active",
          );
        });
    }
    return res;
  };
}

module.exports = { applyYoyLinkInviteEnforceMethods };
