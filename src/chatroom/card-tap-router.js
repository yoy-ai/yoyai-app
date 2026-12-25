"use strict";
/**
 * card-tap-router.js — the ONE channel-neutral entry point for a card button tap.
 *
 * WHY [Boss directive 2026-12-24]: the main chatroom drew interactive cards but
 * set `btn.disabled = true`, so the buttons were visible and dead — the user had
 * to go back to Telegram and tap there. Telegram works because handleUpdate()
 * routes `callback_query.data` into reply-card.handleCallbackQuery(). That
 * handler reads ONLY `cbq.data` (channel-neutral), so the chatroom can call the
 * SAME handler: one implementation, no second code path, no drift.
 *
 * CONTRACT
 *   dispatchCardTap(data) → { ok, family, action?, card?, toast?, reason? }
 * Never throws: a tap must never break the renderer's IPC call.
 */

const logger = require("../runtime/logger");

/** Human text for a resolved action (same wording the Telegram toast uses). */
function _toastFor(rc, res) {
  if (!res) return "";
  if (res.ok && res.action === "noop") return "";
  if (res.ok) {
    try {
      return typeof rc.describeChoice === "function" ? rc.describeChoice(res.action) || "" : "";
    } catch (e) {
      logger.debug("[card-tap] describeChoice skipped: " + ((e && e.message) || e));
      return "";
    }
  }
  switch (res.reason) {
    case "already-resolved":
      return "Already handled.";
    case "not-found":
      return "This card has expired.";
    case "no-draft":
      return "Draft first: tap Reply.";
    case "draft-failed":
      return "Could not draft a reply — tap Reply to try again.";
    case "send-failed":
      return "Could not send — nothing left YOY. Tap Send to retry.";
    default:
      return "Something went wrong — nothing was sent.";
  }
}

/**
 * Dispatch one card button tap from any channel (main chatroom today).
 * @param {string} data the button's callback_data
 * @returns {Promise<{ok:boolean, family:string, action?:string, card?:object, toast?:string, reason?:string}>}
 */
async function dispatchCardTap(data) {
  if (typeof data !== "string" || !data) return { ok: false, family: "none", reason: "bad-data" };
  try {
    const rc = require("../email/reply-card");
    if (rc && typeof rc.isOurs === "function" && rc.isOurs(data)) {
      const res = await rc.handleCallbackQuery({ data });
      return {
        ok: !!(res && res.ok),
        family: "yoye",
        action: res && res.action,
        card: res && res.card,
        toast: _toastFor(rc, res),
        reason: res && res.reason,
      };
    }
    return { ok: false, family: "unknown", reason: "not-a-known-card" };
  } catch (e) {
    logger.debug("[card-tap] dispatch failed: " + ((e && e.message) || e));
    return { ok: false, family: "error", reason: String((e && e.message) || e) };
  }
}

module.exports = { dispatchCardTap };
