"use strict";
/**
 * history-cap.js — hard BYTE budget + compaction-durability helper for
 * persisted chat history (topics/<id>/history.json).
 *
 * ROOT-CAUSE FIX (2026-09-25, Fay deep audit):
 *   history.json files grew unbounded (observed up to 15.6 MB) because the ONLY
 *   bound was a message-COUNT cap (slice(-500)) — and each message can be many
 *   KB, so 500 giant messages = tens of MB. Worse, the B4 disk compaction
 *   (graduated-summarizer.writeBackHistory) was silently undone every turn:
 *   saveHistory()/saveTopicHistory() merge-on-save UNION the raw in-memory
 *   array (loaded from disk BEFORE compaction) with the compacted disk file,
 *   which resurrects every folded message and re-inflates the file.
 *
 *   This module provides two guarantees:
 *     1. DURABLE COMPACTION — once a topic's history.json is written with
 *        { compacted:true, compactedThroughTs }, later saves must NOT resurrect
 *        messages at/below the cutoff. (isCompacted / compactionCutoff)
 *     2. BYTE-CAP — the FINAL write set is bounded in BYTES (not just count),
 *        regardless of any merge behaviour. (capHistoryBytes)
 *
 * Pure functions, zero I/O. Safe to require from any process.
 */

const DEFAULT_MAX_BYTES =
  Number(process.env.YOY_HISTORY_MAX_BYTES) > 0
    ? Number(process.env.YOY_HISTORY_MAX_BYTES)
    : 2 * 1024 * 1024; // 2 MB

// Never evict below this many messages, even if they exceed the byte budget.
const MIN_KEEP = 12;

function _tsOf(m) {
  const t = m && m.timestamp;
  if (typeof t === "number") return t > 0 ? t : 0;
  if (typeof t === "string") {
    const p = Date.parse(t);
    return Number.isNaN(p) ? 0 : p;
  }
  return 0;
}

/** Max epoch-ms timestamp across a message array (0 when none). */
function maxTs(messages) {
  let mx = 0;
  for (const m of Array.isArray(messages) ? messages : []) {
    const t = _tsOf(m);
    if (t > mx) mx = t;
  }
  return mx;
}

/** True when the on-disk history object carries the durable compaction marker. */
function isCompacted(diskObj) {
  return !!(diskObj && diskObj.compacted === true);
}

/**
 * The timestamp at/below which messages have been folded away by compaction.
 * Prefers the explicit marker; falls back to the newest timestamp present on
 * disk (covers files written before compactedThroughTs existed).
 */
function compactionCutoff(diskObj, diskMsgs) {
  const explicit = Number(diskObj && diskObj.compactedThroughTs);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;
  return maxTs(diskMsgs);
}

/**
 * Bound a message array to `maxBytes` of serialized JSON size by evicting the
 * OLDEST messages. gs_summary / "[Graduated summary" gist messages are evicted
 * LAST so the cumulative summary survives as long as possible. Never evicts
 * below `minKeep` messages.
 *
 * @returns {{messages:Array, evicted:number, bytes:number, over:boolean}}
 */
function capHistoryBytes(messages, maxBytes = DEFAULT_MAX_BYTES, opts = {}) {
  if (!Array.isArray(messages)) return { messages: messages, evicted: 0, bytes: 0, over: false };
  const minKeep = opts.minKeep || MIN_KEEP;
  // D25-F001: measure the SAME serialization the save paths actually write.
  // topic-manager.saveTopicHistory + relay-channel-methods both persist pretty
  // JSON (JSON.stringify(data, null, 2)); measuring compact JSON under-counts
  // by the per-message pretty overhead, so a "2MB hard cap" is breached on disk
  // by ~25-40% for short-message histories. Callers pass { indent: 2 }.
  const indent = Number.isFinite(opts.indent) ? opts.indent : 0;
  const wrap = (arr) => JSON.stringify({ messages: arr, savedAt: "x".repeat(28) }, null, indent);
  let bytes = wrap(messages).length;
  if (bytes <= maxBytes || messages.length <= minKeep) {
    return { messages, evicted: 0, bytes, over: bytes > maxBytes };
  }
  const keep = messages.slice();
  let evicted = 0;
  while (keep.length > minKeep && wrap(keep).length > maxBytes) {
    let idx = keep.findIndex(
      (m) =>
        !(
          m &&
          (m.type === "gs_summary" ||
            String(m.text || m.content || "").startsWith("[Graduated summary"))
        ),
    );
    if (idx === -1) idx = 0; // all summaries — drop the oldest anyway
    keep.splice(idx, 1);
    evicted++;
  }
  bytes = wrap(keep).length;
  return { messages: keep, evicted, bytes, over: bytes > maxBytes };
}

/**
 * Default identity key for merge de-duplication.
 */
function defaultMergeKey(m) {
  return (m.role || '?') + ':' + (m.timestamp || 0) + ':' + (m._eventId || '') + ':' + String(m.text || m.content || '').slice(0, 60);
}

/**
 * Merge a COMPACTED on-disk history with the in-memory message array.
 *
 * The durable-compaction rule used to be copy-pasted inline into two save
 * paths (relay-channel-methods.saveHistory, topic-manager.saveTopicHistory).
 * Duplicated logic with no callable unit is exactly why P6-HISTORY-CAP T-019
 * had to re-implement the algorithm inside the test - so the test proved
 * nothing about production. Extracted here so the rule is tested once, real.
 *
 * Rule: messages at/below the compaction cutoff are NEVER resurrected; only
 * genuinely new messages (maxTs > cutoff) are appended, de-duplicated by key.
 * Messages are returned UNSORTED - callers apply their own _sortChrono so
 * each save path keeps its exact previous ordering semantics.
 *
 * @returns {{messages: Array, cutoff: number, appended: number}}
 */
function mergeCompactedHistory(diskObj, diskMsgs, incomingMsgs, opts = {}) {
  const cut = compactionCutoff(diskObj, diskMsgs);
  const incoming = Array.isArray(incomingMsgs) ? incomingMsgs : [];
  const newIn = incoming.filter((m) => maxTs([m]) > cut);
  const keyOf = typeof opts.keyOf === 'function' ? opts.keyOf : defaultMergeKey;
  const seen = new Set();
  const merged = [];
  const diskList = Array.isArray(diskMsgs) ? diskMsgs : [];
  for (const m of [...diskList, ...newIn]) {
    const k = keyOf(m);
    if (!seen.has(k)) {
      seen.add(k);
      merged.push(m);
    }
  }
  return { messages: merged, cutoff: cut, appended: newIn.length };
}
module.exports = {
  capHistoryBytes,
  isCompacted,
  compactionCutoff,
  mergeCompactedHistory,

  maxTs,
  DEFAULT_MAX_BYTES
};
