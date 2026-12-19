"use strict";
/**
 * history-writer.js — SINGLE write core for topic history (MISSION-A, 2026-11-12)
 *
 * ROOT CAUSE THIS CLOSES
 * ----------------------
 * `topics/<id>/history.json` had THREE independent writers
 * (`relay.saveHistory`, `TopicManager.saveTopicHistory`, and the yoy-link
 * `_chatHistory` debounce), each carrying its own COPY of the same logic:
 *   - 90s same-role-same-text dedup  (2 copies, one self-labelled "Parity with
 *     relay.saveHistory()" — the direct evidence of copy-paste drift)
 *   - temp+rename atomic write       (2 copies, plus the shared util)
 *   - disk merge / byte-cap / backup rotation
 * Because the two copies could disagree, every bug had to be fixed twice and a
 * fix on one path silently did not exist on the other. That produced the whole
 * 24-commit patch train (494234052 → 1ae282379).
 *
 * THE ONE RULE
 * ------------
 * Message normalisation (timestamp / marker / system-error / identity dedup /
 * disk merge / byte-cap / backup rotation / atomic write) is implemented HERE,
 * exactly once. Callers either delegate to `TopicManager.saveTopicHistory()`
 * (production path) or call `buildPayload()` + `writeAtomicJSON()` (legacy
 * no-topicManager path). No caller may re-implement any of these steps.
 */
const fs = require("fs");
const logger = require("../../runtime/logger");
const hc = require("../../runtime/history-cap");
const leakMarkers = require("../../runtime/leak-markers");
const { stripToolMarkup, hasToolMarkup } = require("../../chatroom/sanitize-tool-markup");
const { writeJsonAtomicSync } = require("../../runtime/util/atomic-write");

/** The one dedup window. Was duplicated in relay + topic paths with the same
 *  literal 90000 — kept as a named constant so it can never drift again. */
const DEDUP_WINDOW_MS = 90000;
/** The one retention bound for a topic history file. */
const KEEP_MSGS = 500;

/** Mixed-format safe timestamp → epoch ms (numbers and ISO strings coexist). */
function tsMs(m) {
  if (!m) return 0;
  const t = m.timestamp;
  if (typeof t === "number") return t > 0 ? t : 0;
  if (typeof t === "string") {
    const p = Date.parse(t);
    return Number.isNaN(p) ? 0 : p;
  }
  return 0;
}

/** Stable chronological sort; equal timestamps keep insertion order. */
function sortChrono(arr) {
  if (!Array.isArray(arr) || arr.length < 2) return arr;
  return arr
    .map((m, i) => ({ m, i }))
    .sort((a, b) => {
      const d = tsMs(a.m) - tsMs(b.m);
      return d !== 0 ? d : a.i - b.i;
    })
    .map((x) => x.m);
}

/** Session artifacts (error bubbles) are UI state, never conversation content. */
function isSystemErrorText(t) {
  if (!t) return false;
  return (
    t.startsWith("[AI error:") ||
    t.startsWith("❌ Error:") ||
    t.startsWith("❌ No response") ||
    t.startsWith("⚠️ Error processing") ||
    t.startsWith("⚠️ AI error:")
  );
}

/** Normalise legacy ISO-string timestamps in place. */
function normalizeTimestamps(msgs) {
  for (const m of msgs) {
    if (!m) continue;
    const t = m.timestamp;
    if (typeof t === "number" && t > 0) continue;
    if (typeof t === "string" && t) {
      const p = Date.parse(t);
      if (!Number.isNaN(p)) {
        m.timestamp = p;
        continue;
      }
    }
    m.timestamp = Date.now();
  }
  return msgs;
}

/**
 * THE sanitizer for anything entering history. Internal injection markers,
 * think-mode frames, provider tool-call markup and every dialect registered in
 * leak-markers.js are stripped here — the single chokepoint.
 */
function sanitizeEntries(msgs) {
  if (!Array.isArray(msgs)) return msgs;
  const MEMCTX_RE = /\[\[INTERNAL-MEMORY-CONTEXT\]\][\s\S]*?\[\[\/INTERNAL-MEMORY-CONTEXT\]\]\s*/g;
  for (const m of msgs) {
    if (!m) continue;
    // Callers may carry `content` instead of `text` — normalise once, here.
    if (typeof m.text !== "string" && typeof m.content === "string") m.text = m.content;
    if (typeof m.text !== "string") continue;
    m.text = m.text.replace(/__YOY_THINK__\s*/g, "");
    if (m.text.includes("[[INTERNAL-MEMORY-CONTEXT]]") || m.text.includes("[[/INTERNAL-MEMORY-CONTEXT]]")) {
      m.text = m.text
        .replace(MEMCTX_RE, "")
        .replace(/\[\[INTERNAL-MEMORY-CONTEXT\]\][\s\S]*$/, "")
        .replace(/\[\[\/INTERNAL-MEMORY-CONTEXT\]\]/g, "")
        .trim();
    }
    if (hasToolMarkup(m.text)) m.text = stripToolMarkup(m.text);
    if (leakMarkers.hasLeak(m.text)) m.text = leakMarkers.stripLeaks(m.text).trim();
  }
  return msgs;
}

/** Identity key for merge-on-save. `_eventId` is part of the key on purpose:
 *  two same-text messages with different event ids are distinct events and must
 *  both survive (R02-F001). */
function mergeKey(m) {
  if (!m) return Math.random().toString();
  return (
    (m.role || "?") +
    ":" +
    (m.timestamp || 0) +
    ":" +
    (m._eventId || "") +
    ":" +
    String(m.text || m.content || "").slice(0, 60)
  );
}

/**
 * THE dedup. Same-role same-text inside 90s collapses ONLY when identity says
 * they are the same event:
 *   - both carry `_eventId` and they match  → true duplicate write → drop
 *   - neither carries `_eventId`             → legacy in-process double-write → drop
 *   - different identities                   → legitimate re-send → keep both
 */
function dedupeEntries(msgs) {
  const out = [];
  for (const m of msgs) {
    if (!m) continue;
    const prev = out[out.length - 1];
    if (
      prev &&
      prev.role === m.role &&
      String(prev.text || "") === String(m.text || "") &&
      m.timestamp - prev.timestamp < DEDUP_WINDOW_MS
    ) {
      if (prev._eventId && m._eventId && prev._eventId === m._eventId) continue;
      if (!prev._eventId && !m._eventId) continue;
      // distinct identities → fall through and keep both
    }
    out.push(m);
  }
  return out;
}

/** Merge incoming over on-disk messages (incoming wins on identical keys). */
function mergeWithDisk(diskMsgs, incoming) {
  const seen = new Set();
  const merged = [];
  incoming.forEach((m) => {
    const k = mergeKey(m);
    if (seen.has(k)) return;
    seen.add(k);
    merged.push(m);
  });
  diskMsgs.forEach((m) => {
    const k = mergeKey(m);
    if (seen.has(k)) return;
    seen.add(k);
    merged.push(m);
  });
  return sortChrono(merged);
}

/**
 * Backup rotation. ONE rotation point for the whole app — previously lived in
 * relay.saveHistory and was about to be lost when relay stopped writing.
 * Only a parseable current file becomes .backup.1 (a corrupt file must never
 * overwrite the last good disaster-recovery copy).
 */
function rotateBackups(filePath, warnOnce) {
  const warn = typeof warnOnce === "function" ? warnOnce : () => {};
  try {
    for (let i = 2; i >= 1; i--) {
      const oldPath = filePath + `.backup.${i}`;
      const newPath = filePath + `.backup.${i + 1}`;
      if (fs.existsSync(oldPath)) fs.renameSync(oldPath, newPath);
    }
    if (fs.existsSync(filePath)) {
      try {
        JSON.parse(fs.readFileSync(filePath, "utf8"));
        fs.copyFileSync(filePath, filePath + ".backup.1");
      } catch (_e) {
        // best-effort: corrupt current file is never promoted to .backup.1; recorded via warn("backup-corrupt")
        warn("backup-corrupt", _e);
        /* intentional: corrupt backup copy is best-effort */
      }
    }
  } catch (_e) {
    // best-effort: rotation is non-fatal to the write path; recorded via warn("backup-rotate")
    warn("backup-rotate", _e);
    /* intentional: backup rotation is best-effort */
  }
}

/** Atomic JSON write — the shared util, never a local copy. */
function writeAtomicJSON(filePath, obj) {
  writeJsonAtomicSync(filePath, obj, 2);
}

/** Read the on-disk history, or null when absent/unparseable. */
function readDisk(filePath) {
  try {
    if (!fs.existsSync(filePath)) return { msgs: [], exists: false, data: null };
    const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return { msgs: Array.isArray(data.messages) ? data.messages : [], exists: true, data };
  } catch (_e) {
    return { msgs: [], exists: true, data: null, unreadable: true };
  }
}

// SINGLE OWNER of the persisted-history retention bound (debt row ::249):
// KEEP_MSGS count cap + byte budget + savedAt payload, one call for all writers.
function capForDisk(msgs) {
  const capped = hc.capHistoryBytes(msgs.slice(-KEEP_MSGS), hc.DEFAULT_MAX_BYTES, { indent: 2 });
  capped.savedAt = new Date().toISOString();
  return capped;
}

/**
 * Build the exact object that gets written to disk. Every writer of a history
 * file goes through this — normalise → sanitize → system-error filter → dedupe
 * → merge-with-disk → byte-cap.
 *
 * @returns {object|null} payload, or null when the empty-write guard blocked it
 */
function buildPayload(historyFile, entries, opts) {
  const options = opts || {};
  const warn = typeof options.warn === "function" ? options.warn : () => {};
  let msgs = sanitizeEntries(Array.isArray(entries) ? entries.slice() : []);

  const disk = readDisk(historyFile);
  if (disk.unreadable) warn("merge-read", null);
  // DURABLE COMPACTION: a compacted disk file is authoritative — its cutoff
  // must survive this write, otherwise cap eviction silently un-compacts it.
  let _compacted = false;
  let _cutoff = 0;
  if (disk.data && hc.isCompacted(disk.data)) {
    _compacted = true;
    const _res = hc.mergeCompactedHistory(disk.data, disk.msgs, msgs);
    msgs = sortChrono(_res.messages);
    _cutoff = _res.cutoff;
  }

  // EMPTY-WRITE GUARD: [] incoming + real disk content = wipe bug. Refuse.
  if (msgs.length === 0 && disk.msgs.length > 0) {
    warn("empty-blocked", null);
    return null;
  }

  normalizeTimestamps(msgs);
  msgs = msgs.filter((m) => !isSystemErrorText(m.text));
  msgs = dedupeEntries(sortChrono(msgs));
  if (!_compacted) msgs = mergeWithDisk(disk.msgs, msgs);

  const data = capForDisk(msgs);
  if (_compacted || options.compacted) {
    data.compacted = true;
    data.compactedThroughTs = _compacted ? _cutoff : options.compactedThroughTs || 0;
  }
  return data;
}

module.exports = {
  DEDUP_WINDOW_MS,
  capForDisk,
  tsMs,
  sortChrono,
  isSystemErrorText,
  normalizeTimestamps,
  sanitizeEntries,
  mergeKey,
  dedupeEntries,
  mergeWithDisk,
  rotateBackups,
  writeAtomicJSON,
  readDisk,
  buildPayload,
};
