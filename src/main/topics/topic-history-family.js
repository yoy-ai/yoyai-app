// Auto-carved from src/main/topics/topic-manager.js L506-892 [AME u311]
// History-persistence family: load/save + internal-marker sanitising + atomic writes.
// Methods moved BYTE-VERBATIM inside a class body (no commas added), then grafted
// onto TopicManager.prototype via property descriptors at module load.
//
// zone sha256: c85c4d811fe26b208a861dd4157715a57dfe6e35387000d1f155596b317aa714
"use strict";

const path = require("path");
// ── src/main/topics band (queue row L916, 2026-11-18): every raw fs probe in the
// history family (exists/read/mkdir/stat/copy across load, backup-chain recovery,
// empty-write guard, merge-on-save and rescue-copy) moves to the boundary-fs
// single owner — the call is byte-identical, the rule audit lives in the owner. ──
const bfs = require("../../runtime/util/boundary-fs");
const logger = require("../../runtime/logger");
const { stripToolMarkup, hasToolMarkup } = require("../../chatroom/sanitize-tool-markup");
const hc = require("../../runtime/history-cap");
// MISSION-A (2026-11-12): normalisation / marker-sanitise / identity dedup /
// merge / cap / backup rotation / atomic write are implemented ONCE in
// history-writer.js and shared with relay.saveHistory(). This file must never
// grow a second copy of any of them again.
const hw = require("./history-writer");
const { writeFileAtomicSync } = require("../../runtime/util/atomic-write");

// ── FAIL-OPEN GUARD OBSERVABILITY (2026-11-09) ───────────────────────────────
// Both safety nets in this file (empty-write guard, merge-on-save) DEGRADE when
// the on-disk history cannot be read. Until now every degradation path was an
// empty catch, so one corrupt/unreadable history file silently disabled both
// nets at once — with zero signal for as long as it lasted.
// Bounded warn-once: cap 8, keyed by site + error class. Unbounded logging from
// the 60s auto-save loop would turn a corrupt file into a log flood.
// Error CLASS only — never e.message (it can embed absolute paths and slices of
// the JSON payload that failed to parse).
const _HIST_WARN_CAP = 8;
const _histWarnSeen = new Set();
// One rescue copy per history file per process. Without this bound a corrupt
// file + the 60s auto-save loop would write a fresh .unreadable copy every
// minute and fill the topic dir — the observability fix must not become the
// new disk-leak.
const _histRescueSeen = new Set();
// ── [ROW49 2026-11-22] QUERYABLE LOAD DIAGNOSTICS ────────────────────────────
// Last loadTopicHistory() outcome per topic id: {kind:"ok"} on a clean parse,
// {kind:"recovered-from-backup", from:".backup.N"} when the backup chain healed
// a corrupt live file, {kind:"total-loss"} when live AND every backup were
// unparseable. Doctrine 5: a user-facing failure path must end in something
// queryable, not a log line nobody can ask for. Keyed by topic id — bounded by
// the topic count, one small object each.
const _histLoadDiag = new Map();
function _histWarnKey(site, err) {
  return site + ":" + ((err && (err.code || err.name)) || "Unknown");
}

// ── PRE-CREATION GUARD (2026-08-30) — single owner (2026-11-16) ──────────────
// Messages timestamped before a topic's createdAt are foreign-session arrivals
// (stale refs from a topic-switch race). Never persist them. save() used to
// inline this triple (tsOf + isForeign + filter) TWICE — the copies had already
// drifted in name (_tsOf/_cm vs _tsOf2/_cm2) and each re-implemented hw.tsMs
// verbatim. One owner now; the common (nothing-foreign) path returns the input
// array untouched so it never pays for a copy.
function _preCreationBoundary(topicMeta) {
  if (!topicMeta || topicMeta.isHome || !topicMeta.createdAt) return 0;
  const ms = new Date(topicMeta.createdAt).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function _dropPreCreation(msgs, boundaryMs) {
  if (!boundaryMs || msgs.length === 0) return { msgs, dropped: 0 };
  const isForeign = (m) => {
    const t = hw.tsMs(m);
    return t > 0 && t < boundaryMs;
  };
  const dropped = msgs.filter(isForeign).length;
  return dropped === 0 ? { msgs, dropped: 0 } : { msgs: msgs.filter((m) => !isForeign(m)), dropped };
}

class TopicHistoryFamily {
  /**
   * Load chat history for a specific topic
   * @param {string} topicId - Topic ID (defaults to active)
   * @returns {Array} History messages array
   */
  loadTopicHistory(topicId) {
    const id = topicId || this._activeTopicId;
    const historyFile = this._historyFile(id);

    try {
      if (!bfs.exists(historyFile)) {
        return [];
      }
      const data = JSON.parse(bfs.read(historyFile, "utf8"));
      const msgs = Array.isArray(data.messages) ? data.messages : [];
      // Sort on load too — heals dirty on-disk order (mixed timestamp formats
      // used to defeat the merge sort, leaving stale msgs at the tail).
      _histLoadDiag.set(id, { kind: "ok", at: Date.now() });
      return msgs.length > 1 ? this._sortChrono(msgs) : msgs;
    } catch (e) {
      logger.warn(`[Topics] Failed to load history for ${id}:`, e.message);
      // ── BACKUP CHAIN RECOVERY (2026-08-27) ──────────────────────────────
      // A corrupt/unparseable home file previously returned [] — and then the
      // next saveTopicHistory() call wrote that empty array over the file,
      // permanently destroying the topic. Now: try backup.1 → 2 → 3 before
      // giving up, and NEVER write an empty array over a file that has
      // recoverable backups.
      for (const suffix of [".backup.1", ".backup.2", ".backup.3"]) {
        try {
          const bakPath = historyFile + suffix;
          if (!bfs.exists(bakPath)) continue;
          const bakData = JSON.parse(bfs.read(bakPath, "utf8"));
          const bakMsgs = Array.isArray(bakData.messages) ? bakData.messages : [];
          if (bakMsgs.length > 0) {
            logger.info(`[Topics] Recovered ${bakMsgs.length} msgs for "${id}" from ${suffix}`);
            _histLoadDiag.set(id, { kind: "recovered-from-backup", from: suffix, at: Date.now() });
            // Restore the good backup as the live file immediately
            const recovered = { messages: bakMsgs, savedAt: new Date().toISOString() };
            this._atomicWriteJSON(historyFile, recovered);
            return bakMsgs;
          }
        } catch (_bakErr) {
          // Last line of defence: if every backup also fails to parse, this
          // path returns [] and the caller may later save over the home file.
          const _k = _histWarnKey("backup-recovery", _bakErr);
          if (!_histWarnSeen.has(_k) && _histWarnSeen.size < _HIST_WARN_CAP) {
            _histWarnSeen.add(_k);
            logger.warn(`[Topics] history guard degraded (${_k})`);
          }
        }
      }
      // ── [ROW49 2026-11-22] TOTAL LOSS — queryable + rescue copy ────────
      // Live AND every backup were unparseable. Returning [] silently was the
      // defect: the caller renders an empty chat, and the next save overwrites
      // the only remaining evidence. Record the outcome where it can be asked
      // for, and preserve the corrupt bytes on disk exactly like the merge
      // path does — same `.unreadable.<ts>` convention, same ONE-copy-per-file
      // bound (shared _histRescueSeen), same bounded warn (cap 8).
      _histLoadDiag.set(id, { kind: "total-loss", at: Date.now() });
      try {
        if (bfs.exists(historyFile) && !_histRescueSeen.has(historyFile)) {
          _histRescueSeen.add(historyFile);
          const _rescue = `${historyFile}.unreadable.${Date.now()}`;
          bfs.copy(historyFile, _rescue);
          logger.warn(`[Topics] Preserved unreadable history for "${id}" as ${path.basename(_rescue)} (total-loss rescue)`);
        }
      } catch (_rescueErr) {
        const _kr = _histWarnKey("load-rescue-copy", _rescueErr);
        if (!_histWarnSeen.has(_kr) && _histWarnSeen.size < _HIST_WARN_CAP) {
          _histWarnSeen.add(_kr);
          logger.warn(`[Topics] history guard degraded (${_kr})`);
        }
      }
      return [];
    }
  }

  /**
   * [ROW49 2026-11-22] Last load outcome for a topic — queryable diagnostic.
   * Returns {kind:"ok"} | {kind:"recovered-from-backup",from} |
   * {kind:"total-loss"} | null (topic never loaded this process).
   * @param {string} topicId - Topic ID (defaults to active)
   * @returns {object|null} diagnostic record
   */
  getLastHistoryLoad(topicId) {
    const id = topicId || this._activeTopicId;
    return _histLoadDiag.get(id) || null;
  }

  /**
   * Normalize a message timestamp to epoch milliseconds.
   * History files contain MIXED formats: numeric epoch ms (Date.now() fast-path
   * writes) AND ISO strings (channel/telegram/restore writes). A raw
   * `(a.timestamp||0) - (b.timestamp||0)` sort silently breaks on ISO strings
   * (NaN comparator → sort no-ops → old messages stay at the tail forever —
   * the "chat history shows last-week messages at the bottom" bug, 2026-08-30).
   * @param {object} m - message object
   * @returns {number} epoch ms (0 when unparseable)
   */
  _tsMs(m) {
    if (!m) return 0;
    const t = m.timestamp;
    if (typeof t === "number") return t > 0 ? t : 0;
    if (typeof t === "string") {
      const p = Date.parse(t);
      return Number.isNaN(p) ? 0 : p;
    }
    return 0;
  }

  /**
   * Sort history messages chronologically (mixed-format safe).
   * Stable: equal timestamps keep their insertion order.
   */
  _sortChrono(arr) {
    if (!Array.isArray(arr) || arr.length < 2) return arr;
    return arr
      .map((m, i) => ({ m, i }))
      .sort((a, b) => {
        const d = this._tsMs(a.m) - this._tsMs(b.m);
        return d !== 0 ? d : a.i - b.i;
      })
      .map((x) => x.m);
  }

  /**
   * Save chat history for a specific topic
   * @param {string} topicId - Topic ID
   * @param {Array} messages - History messages
   */

  // ── INTERNAL-MARKER SANITIZE (2026-09-24) ────────────────────────────────
  // History must NEVER persist internal injection markers:
  //  - "__YOY_THINK__" prefix (frontend think-mode marker)
  //  - [[INTERNAL-MEMORY-CONTEXT]]...[[/INTERNAL-MEMORY-CONTEXT]] blocks
  //    (DCI memory recall injected before the LLM call, never meant to be
  //    stored or displayed — leaked into UI on restore paths and inflated
  //    every subsequent prompt, feeding topic bloat e.g. 3.8MB Eric HOME).
  // Applied at BOTH save chokepoints (here + relay saveHistory) so disk
  // stays clean regardless of caller. Zero I/O added; regex on save only.
  _sanitizeInternalMarkers(messages) {
    // SINGLE implementation lives in history-writer.sanitizeEntries():
    // __YOY_THINK__ frames, [[INTERNAL-MEMORY-CONTEXT]] blocks (incl. orphan
    // open/close), provider tool-call markup and the whole leak-markers registry.
    // Duplicating that list here is exactly how the two writers drifted apart.
    return hw.sanitizeEntries(messages);
  }

  _atomicWriteRaw(file, contents) {
    // Was a third private temp+rename implementation. runtime/util/atomic-write
    // is the tested one (24 modules already use it); same semantics, one copy.
    writeFileAtomicSync(file, contents, "utf8");
  }

  _atomicWriteJSON(file, obj) {
    hw.writeAtomicJSON(file, obj);
  }

  saveTopicHistory(topicId, messages) {
    const id = topicId || this._activeTopicId;
    const historyFile = this._historyFile(id);

    try {
      // Ensure directory exists
      const dir = this._topicDir(id);
      if (!bfs.exists(dir)) {
        bfs.mkdirp(dir);
      }

      // MERGE-ON-SAVE (2026-08-27): mirror of the relay saveHistory() merge guard.
      // Problem: callers may pass a partial in-memory array (e.g. request-bound refs
      // loaded before an external restore, or scheduled-task slices). A full
      // overwrite then silently destroys a larger on-disk history — the
      // "history vanished after restart" bug.
      // Fix: merge incoming into on-disk messages (dedup by role+timestamp+text
      // prefix), keep most recent 500. Incoming wins on identical keys.
      let outMsgs = this._sanitizeInternalMarkers(Array.isArray(messages) ? messages : []);

      // ── EMPTY-WRITE GUARD — single owner _emptyWriteBlocked(): an incoming
      // [] must never wipe a non-empty (or unverifiable) on-disk file.
      // Tri-state contract: true = explicit block; undefined = fail-closed
      // block (unreadable file, the bare `return;` path inside); false = write.
      if (outMsgs.length === 0 && this._emptyWriteBlocked(historyFile, id) !== false) return;

      // -- PRE-CREATION GUARD (2026-08-30) --
      // Messages timestamped before the topic's createdAt are foreign-session
      // arrivals (stale refs from a topic-switch race). Never persist them.
      const _topicMeta = this.meta.topics.find((t) => t.id === id);
      const _preBoundary = _preCreationBoundary(_topicMeta);
      if (_preBoundary && outMsgs.length > 0) {
        const _pre = _dropPreCreation(outMsgs, _preBoundary);
        if (_pre.dropped > 0) {
          logger.warn(
            "[Topics] BLOCKED " + _pre.dropped + " pre-creation msg(s) for " + id + " - stale-session contamination",
          );
          outMsgs = _pre.msgs;
        }
      }

      // ── MERGE-ON-SAVE + DURABLE COMPACTION + FAIL-SAFE RESCUE — single
      // owner _mergeWithDisk(). The partial-writer superset merge, the
      // compaction honour and the unreadable-file rescue copy live there.
      const _m = this._mergeWithDisk(historyFile, id, outMsgs, messages, _preBoundary);
      outMsgs = _m.msgs;
      const _preserveCompacted = _m.compacted;
      const _preserveCutoff = _m.cutoff;

      // [2026-12-09] NOTHING NEW ON DISK -> GET OUT. Without this the save still
      // normalised, deduped, capped, archived and rewrote the whole file on every
      // autosave tick, which is where the 31s event-loop stall came from (#5055).
      if (_m.unchanged) return;

      // ── NORMALISE → FILTER → DEDUP (single implementation) ─────────────
      // Was: a private copy of relay.saveHistory()'s 90s dedup, WITHOUT its
      // _eventId identity logic — so the two writers disagreed on what a
      // duplicate even is. Both now call history-writer.dedupeEntries().
      hw.normalizeTimestamps(outMsgs);
      outMsgs = outMsgs.filter((m) => !hw.isSystemErrorText(m && (m.text || m.content)));
      outMsgs = hw.dedupeEntries(hw.sortChrono(outMsgs));

      // COUNT+BYTE CAP + payload — single owner hw.capForDisk() (was a
      // hardcoded slice(-500) + hand-copied {messages, savedAt} twin).
      const data = hw.capForDisk(this._sortChrono(outMsgs));
      if (data.evicted > 0) {
        logger.warn(`[Topics] History byte-cap "${id}": evicted ${data.evicted} oldest msg(s) → ${data.bytes} bytes`);
      }
      // Preserve the durable compaction marker so later saves keep honouring it.
      if (_preserveCompacted) {
        data.compacted = true;
        data.compactedThroughTs = _preserveCutoff;
      }
      // ── [V6 P4] PER-TURN ARCHIVE — single owner _archivePerTurn().
      this._archivePerTurn(this._topicsDir(), id, outMsgs);

      // Backup rotation is owned HERE now (it used to live in relay.saveHistory,
      // which no longer writes). One rotation point for the whole app.
      hw.rotateBackups(historyFile, (site) => {
        const _k = _histWarnKey(site, null);
        if (!_histWarnSeen.has(_k) && _histWarnSeen.size < _HIST_WARN_CAP) {
          _histWarnSeen.add(_k);
          logger.warn(`[Topics] History backup degraded (${site})`);
        }
      });

      this._atomicWriteJSON(historyFile, data);

      // Update meta
      const topic = this.meta.topics.find((t) => t.id === id);
      if (topic) {
        topic.messageCount = messages.length;
        topic.lastActivity = new Date().toISOString();
        this._saveMeta();
      }
    } catch (e) {
      logger.error(`[Topics] Failed to save history for ${id}:`, e.message);
    }
  }

  /**
   * EMPTY-WRITE GUARD (2026-08-27) — single owner since 2026-11-18, carved
   * verbatim out of saveTopicHistory() (the CC67 knot). Returns true when an
   * incoming-empty write must be REFUSED. FAIL-CLOSED: an unreadable file
   * counts as "has content" — nothing is lost by blocking an empty write,
   * everything is lost by allowing it. Only a verified 0-byte file passes.
   */
  _emptyWriteBlocked(historyFile, id) {
    // ── EMPTY-WRITE GUARD (2026-08-27) ─────────────────────────────────
    // A caller passing [] while the disk file has real content is almost
    // always a bug (empty-boot race, factory-reset leak, stale ref). Writing
    // it would wipe the topic — and then the 60s auto-save rotates the empty
    // file through backups, destroying all recovery copies within minutes
    // (the "Brian home wiped every minute" bug). Refuse the write.
    try {
      if (bfs.exists(historyFile)) {
        const _diskCheck = JSON.parse(bfs.read(historyFile, "utf8"));
        const _diskCount = Array.isArray(_diskCheck.messages) ? _diskCheck.messages.length : 0;
        if (_diskCount > 0) {
          logger.warn(
            `[Topics] BLOCKED empty overwrite of "${id}" (disk has ${_diskCount} msgs) — keeping disk content`,
          );
          return true;
        }
      }
    } catch (_readErr) {
      // FAIL-CLOSED (2026-11-09): the file EXISTS but cannot be read or
      // parsed (corrupt JSON, EACCES, truncated tail). Falling through wrote
      // the incoming [] straight over it — the exact destruction this guard
      // exists to prevent, with the guard's own protection silently
      // disabled. An unverifiable non-empty file is treated as "has
      // content": refuse the empty write. Nothing is lost by blocking an
      // empty write; everything is lost by allowing it.
      const _k = _histWarnKey("empty-guard-read", _readErr);
      if (!_histWarnSeen.has(_k) && _histWarnSeen.size < _HIST_WARN_CAP) {
        _histWarnSeen.add(_k);
        logger.warn(`[Topics] history guard degraded (${_k}) — empty write blocked for "${id}"`);
      }
      let _sz = -1;
      try {
        _sz = bfs.stat(historyFile).size;
      } catch (_statErr) {
        const _ks = _histWarnKey("empty-guard-stat", _statErr);
        if (!_histWarnSeen.has(_ks) && _histWarnSeen.size < _HIST_WARN_CAP) {
          _histWarnSeen.add(_ks);
          logger.warn(`[Topics] history guard degraded (${_ks})`);
        }
      }
      // size 0 = nothing on disk to destroy (truncated/never-written) → write.
      // Verbatim bare `return;` = fail-closed block (undefined !== false at caller).
      if (_sz !== 0) return;
    }
    return false;
  }

  /**
   * MERGE-ON-SAVE (2026-08-27) + DURABLE COMPACTION + FAIL-SAFE RESCUE —
   * single owner since 2026-11-18, carved verbatim out of saveTopicHistory().
   * Mirrors the relay saveHistory() merge guard: identity-key superset check
   * (R02-F002), compaction honouring, and the unreadable-file rescue copy.
   * Returns { msgs, compacted, cutoff }; behaviour byte-identical.
   */
  _mergeWithDisk(historyFile, id, outMsgs, messages, preBoundaryMs) {
    let compacted = false;
    let cutoff = 0;
    // ── [2026-12-09] NO-CHANGE SHORTCUT ──────────────────────────────────
    // The autosave path calls this every ~60s. When the on-disk history is
    // already compacted AND the incoming set adds nothing, the code below
    // re-parsed the file and re-merged all N messages to produce exactly what
    // was already there: measured on a 500-message topic as 171 no-op passes
    // per 500 log lines, each costing up to 31s of event-loop time (issue
    // #5055). A save with nothing to save must cost near zero at any history
    // size, not O(n).
    //
    // The cache is keyed by the file's (mtime,size) pair and stores the parsed
    // messages + cutoff; a hit means "this exact file, already parsed". We only
    // take the shortcut when every incoming message is already represented on
    // disk — a genuine new message still goes through the full merge.
    try {
      if (bfs.exists(historyFile)) {
        const _st = bfs.stat(historyFile);
        const _c = this._diskHistoryCache && this._diskHistoryCache.get(historyFile);
        if (_c && _st && _c.mtimeMs === _st.mtimeMs && _c.size === _st.size) {
          const _keyIn = (m) =>
            (m && ((m.role || "?") + ":" + (m.timestamp || 0) + ":" + String(m.text || m.content || "").slice(0, 60))) || "";
          const _diskKeys = new Set(_c.msgs.map(_keyIn));
          const _nothingNew = (Array.isArray(outMsgs) ? outMsgs : []).every((m) => _diskKeys.has(_keyIn(m)));
          if (_nothingNew) {
            return { msgs: _c.msgs, compacted: _c.compacted, cutoff: _c.cutoff, unchanged: true };
          }
        }
      }
    } catch (_cacheErr) {
      // A cache miss must never change behaviour — fall through to the real path.
      logger.warn("[Topics] no-change guard skipped: " + ((_cacheErr && _cacheErr.message) || _cacheErr));
    }
    try {
      if (bfs.exists(historyFile)) {
        const _onDisk = JSON.parse(bfs.read(historyFile, "utf8"));
        const _diskMsgs = Array.isArray(_onDisk.messages) ? _onDisk.messages : [];
        if (hc.isCompacted(_onDisk)) {
          // DURABLE COMPACTION: the disk file is the authoritative compacted form.
          // Rule extracted to hc.mergeCompactedHistory() - single tested impl.
          // This path keeps its historical key WITHOUT _eventId - keyOf passed
          // explicitly to preserve exact prior behaviour.
          compacted = true;
          const _tmKey = (m) =>
            (m.role || "?") + ":" + (m.timestamp || 0) + ":" + String(m.text || m.content || "").slice(0, 60);
          const _res = hc.mergeCompactedHistory(_onDisk, _diskMsgs, outMsgs, { keyOf: _tmKey });
          cutoff = _res.cutoff;
          // Remember the parsed form so the next autosave with nothing new is O(1).
          try {
            const _st2 = bfs.stat(historyFile);
            if (!this._diskHistoryCache) this._diskHistoryCache = new Map();
            if (this._diskHistoryCache.size > 32) this._diskHistoryCache.clear();
            this._diskHistoryCache.set(historyFile, {
              mtimeMs: _st2.mtimeMs,
              size: _st2.size,
              msgs: _res.messages,
              compacted: true,
              cutoff: _res.cutoff,
            });
          } catch (_cacheSetErr) {
            logger.warn("[Topics] cache store skipped: " + ((_cacheSetErr && _cacheSetErr.message) || _cacheSetErr));
          }
          outMsgs = this._sortChrono(_res.messages);
          logger.info(
            `[Topics] Compacted-honour "${id}": disk=${_diskMsgs.length} + new=${_res.appended} -> ${outMsgs.length} (cutoff ${cutoff})`,
          );
        } else if (
          // R02-F002 (2026-10-09): length comparisons ('<', '!==') can NEVER
          // reliably detect partial writers — equal-length concurrent
          // writers each silently destroyed the other's unique messages
          // (test-proven). Identity-key superset check instead: merge only
          // when disk holds a message the incoming set lacks. A superset
          // incoming = normal full-history save → overwrite is intended.
          _diskMsgs.length > 0 &&
          _diskMsgs.some(
            (m) =>
              !outMsgs.some(
                (n) =>
                  (n.role || "?") === (m.role || "?") &&
                  (n.timestamp || 0) === (m.timestamp || 0) &&
                  String(n.text || n.content || "").slice(0, 60) === String(m.text || m.content || "").slice(0, 60),
              ),
          )
        ) {
          const _seen = new Set();
          const _key = (m) =>
            !m
              ? Math.random().toString()
              : (m.role || "?") + ":" + (m.timestamp || 0) + ":" + String(m.text || m.content || "").slice(0, 60);
          // Seed with incoming (they win), then add disk msgs not present
          outMsgs.forEach((m) => _seen.add(_key(m)));
          const _merged = [...outMsgs];
          _diskMsgs.forEach((m) => {
            const k = _key(m);
            if (!_seen.has(k)) {
              _seen.add(k);
              _merged.push(m);
            }
          });
          // Re-sort by timestamp to keep chronological order after merge
          outMsgs = this._sortChrono(_merged);
          // SANITIZE (2026-08-30): strip pre-creation msgs that slipped onto disk.
          // Single owner: _dropPreCreation() — same guard as the pre-creation block above.
          const _preMerge = _dropPreCreation(_merged, preBoundaryMs);
          if (_preMerge.dropped > 0) {
            logger.warn(
              "[Topics] SANITIZED " + _preMerge.dropped + " pre-creation msg(s) from " + id + " during merge",
            );
          }
          outMsgs = _preMerge.msgs;
          logger.info(
            `[Topics] Merge-on-save for "${id}": disk=${_diskMsgs.length} + incoming=${messages.length} → ${outMsgs.length}`,
          );
        }
      }
    } catch (_readErr2) {
      // FAIL-SAFE (2026-11-09): "save incoming as-is" is right for the live
      // chat (the newest message must persist), but on a file that EXISTS and
      // cannot be parsed it can replace a LARGER on-disk history with a
      // partial in-memory array — exactly the loss merge-on-save was built to
      // stop. Keep writing, but copy the unreadable bytes aside first so
      // recovery stays possible instead of silent.
      const _k = _histWarnKey("merge-read", _readErr2);
      if (!_histWarnSeen.has(_k) && _histWarnSeen.size < _HIST_WARN_CAP) {
        _histWarnSeen.add(_k);
        logger.warn(`[Topics] history guard degraded (${_k}) — merge unable to read disk for "${id}"`);
      }
      try {
        if (bfs.exists(historyFile) && !_histRescueSeen.has(historyFile)) {
          _histRescueSeen.add(historyFile);
          const _rescue = `${historyFile}.unreadable.${Date.now()}`;
          bfs.copy(historyFile, _rescue);
          logger.warn(`[Topics] Preserved unreadable history for "${id}" as ${path.basename(_rescue)}`);
        }
      } catch (_copyErr) {
        const _kc = _histWarnKey("merge-rescue-copy", _copyErr);
        if (!_histWarnSeen.has(_kc) && _histWarnSeen.size < _HIST_WARN_CAP) {
          _histWarnSeen.add(_kc);
          logger.warn(`[Topics] history guard degraded (${_kc})`);
        }
      }
    }
    return { msgs: outMsgs, compacted, cutoff };
  }

  /**
   * [V6 P4 2026-11-09] PER-TURN ARCHIVE — single owner since 2026-11-18,
   * carved verbatim out of saveTopicHistory(). Fail-soft by contract: an
   * archive problem must never cost the turn its history write.
   */
  _archivePerTurn(topicsRoot, id, outMsgs) {
    // ── [V6 P4 2026-11-09] PER-TURN ARCHIVE — the permanent layer ─────
    // Until now the archive was written ONLY by the fold path
    // (gs-history-compression), so a light session that never breached the
    // token budget had NO archive at all — cold-start priming,
    // recall_original and archive-prime had no substrate to read.
    //
    // saveTopicHistory() is the single choke point EVERY turn passes
    // through, and this hook sits BEFORE the byte-cap eviction above, so a
    // message the cap is about to drop from history.json is already
    // permanent here. That closes the last silent-loss window.
    //
    // appendToArchive() dedups on (role, ts, text), so running it every
    // save never duplicates what the fold path already appended, and this
    // whole block is fail-soft: an archive problem must never cost the turn
    // its history write.
    try {
      const _hp = require("../../runtime/sdk/history-projection");
      if (_hp.isProjectionEnabled()) {
        const _arc = _hp.appendToArchive(topicsRoot, id, outMsgs);
        if (_arc && !_arc.ok) {
          logger.warn(`[V6/P4] archive append failed for "${id}": ${_arc.reason}`);
        } else if (_arc && _arc.appended > 0) {
          logger.debug(`[V6/P4] archived ${_arc.appended} msg(s) for "${id}" (total ${_arc.total})`);
        }
      }
    } catch (_arcErr) {
      logger.debug(`[V6/P4] archive append skipped: ${_arcErr && _arcErr.message}`);
    }
  }
}

function applyTopicHistoryFamily(TopicManager) {
  const descs = Object.getOwnPropertyDescriptors(TopicHistoryFamily.prototype);
  delete descs.constructor;
  Object.defineProperties(TopicManager.prototype, descs);
  return TopicManager;
}

module.exports = { applyTopicHistoryFamily, TopicHistoryFamily };
