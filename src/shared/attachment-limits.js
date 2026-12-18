// attachment-limits.js — one owner for "how big may an attachment be", and one honest refusal.
//
// WHY (open FAIL row 177, verified 2026-11-22/23): attaching a 26 MB file produced no size message at all — the turn failed
// later with "No AI configured" plus a generic context warning. The user reads that as "YOY is broken / has no AI", when the
// truth is "that file is too big". Nothing in the app stated a limit, and nothing refused it at the door.
//
// Picking 25 MB: the largest mainstream provider payload (vision/base64) is ~20 MB and base64 inflates by ~33%, so a file
// above ~15 MB cannot reach a model anyway. 25 MB is the ceiling we can honestly accept for local/non-model paths too
// (documents, archives) without inviting a silent failure later.
"use strict";

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

// WHY the count ceiling (open FAIL row 192 / A4 attach-count-cap-30, re-verified 2026-12-10):
// 30 files staged through the picker landed 30/30 with no message, and nothing refused a
// 31st. Every attachment is a preview chip plus a copy in the outbound payload, so an
// unbounded count is the same shape of failure as an oversized file: it is accepted at the
// door and falls over later, where the user reads the failure as "YOY is broken".
const MAX_ATTACHMENTS = 30;

/**
 * Reserve one attachment slot BEFORE any byte is read, so a file the message cannot hold
 * costs no read at all.
 *
 * The ledger is the live `pendingAttachments` array (send/clear reassigns it to a fresh
 * `[]`), so the cap carries no counter of its own and can never drift from what the user
 * sees. `state` is only for callers whose ledger lives in another module (classic scripts):
 * pass `{ used: pendingAttachments.length }` and keep it in step with release.
 *
 * @returns {{ok:true}|{ok:false, error:string}}
 */
function reserveAttachmentSlot(state, name) {
  const used = Number.isFinite(state && state.used) ? Math.trunc(state.used) : NaN;
  if (!Number.isFinite(used) || used < 0) {
    return {
      ok: false,
      error:
        "Attachments could not be counted — nothing was added. Send or clear the current attachments and try again.",
    };
  }
  if (used >= MAX_ATTACHMENTS) {
    const label = name ? `"${name}"` : "That file";
    return {
      ok: false,
      error: `${label} was not added — the limit is ${MAX_ATTACHMENTS} attachments per message. Send these first, or remove one and try again.`,
    };
  }
  state.used++;
  return { ok: true };
}

/** Hand a slot back when a reserved file fails later (too large, unreadable, pipeline error). */
function releaseAttachmentSlot(state) {
  if (state && Number.isFinite(state.used) && state.used > 0) state.used--;
}

function formatMb(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  return mb >= 10 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}

// WHY (files:failure-paths, ledger row 1451, verified 2026-12-10): a file ONE BYTE over the ceiling was refused with
// "is 25 MB — the limit is 25 MB". formatMb rounds both sides to whole MB, so the reason contradicted itself.
// The limit keeps its round figure; a refused file that would print that same figure gets its true one instead.
function formatRefusedMb(bytes) {
  const shown = formatMb(bytes);
  if (shown !== formatMb(MAX_ATTACHMENT_BYTES)) return shown;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * @returns {{ok:true}|{ok:false, error:string}}
 */
function checkAttachmentSize(bytes, name) {
  const label = name ? `"${name}"` : "That file";
  if (!Number.isFinite(bytes) || bytes < 0) {
    return { ok: false, error: `${label} could not be read — its size is unknown.` };
  }
  if (bytes > MAX_ATTACHMENT_BYTES) {
    return {
      ok: false,
      error: `${label} is ${formatRefusedMb(bytes)} — the limit is ${formatMb(MAX_ATTACHMENT_BYTES)}. Try a smaller file or compress it.`,
    };
  }
  return { ok: true };
}

const _api = {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  formatMb,
  formatRefusedMb,
  checkAttachmentSize,
  reserveAttachmentSlot,
  releaseAttachmentSlot,
};
if (typeof module !== "undefined" && module.exports) module.exports = _api;
/* global window */
if (typeof window !== "undefined") {
  // Renderer is a classic script: expose what the UI needs, and the ceilings for the message text.
  window.checkAttachmentSize = checkAttachmentSize;
  window.MAX_ATTACHMENT_BYTES = MAX_ATTACHMENT_BYTES;
  window.reserveAttachmentSlot = reserveAttachmentSlot;
  window.releaseAttachmentSlot = releaseAttachmentSlot;
  window.MAX_ATTACHMENTS = MAX_ATTACHMENTS;
}
