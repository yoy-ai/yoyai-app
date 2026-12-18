// dedup-window.js — single owner for the inbound "processedMessages" dedup
// check + bounded rolling window (200 -> 100) that all 12 chatroom handlers
// previously hand-copied. Fold 2026-11-17 beat 14:36: 12 copies -> 1 owner.
//
// Semantics preserved 1-for-1 from the hand copies:
//   - has()/add()/clear() mirror Set behaviour (this.processedMessages stays a plain Set,
//     reassigned in place when the window trims — existing .clear() callers unaffected)
//   - trim fires only ABOVE 200 entries and keeps the 100 most recent insertions
//     (Set iteration order), exactly like `new Set(arr.slice(-100))`
//   - per-channel debug wording lives at the CALLER (one logger.debug each, no
//     copies of the mechanism), so no log line changes in this fold
//
// If you are adding a NEW chatroom handler: require this module, do not re-copy
// the trim ladder. A fresh hand copy here is exactly the debt this file deleted.

"use strict";

const DEDUP_WINDOW_MAX = 200;
const DEDUP_WINDOW_KEEP = 100;

/** True when `id` was already recorded — caller returns (skips the event). */
function seenDedup(handler, id) {
  return handler.processedMessages.has(id);
}

/**
 * Record `id` and apply the bounded window. Returns nothing; mutates
 * handler.processedMessages in place (reassignment, not mutation of the old Set,
 * matching the hand-copied `this.processedMessages = new Set(arr.slice(-100))`).
 */
function recordDedup(handler, id) {
  handler.processedMessages.add(id);
  if (handler.processedMessages.size > DEDUP_WINDOW_MAX) {
    const arr = Array.from(handler.processedMessages);
    handler.processedMessages = new Set(arr.slice(-DEDUP_WINDOW_KEEP));
  }
}

/** Combined guard for the common `if (seen) return; record();` shape. */
function isDuplicate(handler, id) {
  if (handler.processedMessages.has(id)) return true;
  recordDedup(handler, id);
  return false;
}

module.exports = {
  DEDUP_WINDOW_MAX,
  DEDUP_WINDOW_KEEP,
  seenDedup,
  recordDedup,
  isDuplicate,
};
