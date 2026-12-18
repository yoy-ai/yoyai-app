/**
 * relay-channel-methods.js
 * Extracted from relay.js - channel/broadcast/history methods
 */

const path = require("path");
const { BrowserWindow } = require("electron");
const { getPath } = require("../runtime/paths");
const logger = require("../runtime/logger");
// 2026-11-12 MISSION-A: byte-cap / compaction / dedup / atomic write / backup
// rotation now live in ONE place — src/main/topics/history-writer.js. This file
// no longer writes history itself, so those imports are gone by design.
const hw = require("../main/topics/history-writer");
const boundary = require("../runtime/util/boundary-fs");

// W1110-A39 silent-catch policy: non-fatal catches in this file must leave ONE
// diagnostic trail. Deduped per site so a persistently failing save path cannot
// flood the log on every 60s auto-save tick.
const _warnedSites = new Set();
function _firstTime(site) {
  if (_warnedSites.has(site)) return false;
  _warnedSites.add(site);
  return true;
}

function applyChannelMethods(proto) {
  // ── Mixed-format timestamp helpers (2026-08-30) ─────────────────────────
  // saveHistory() merge used to keep raw insertion order (disk-first, then
  // incoming) and slice(-500) — so stale messages (e.g. last week's Telegram
  // msgs) stayed pinned at the tail forever. Both helpers below are
  // mixed-format safe (epoch ms numbers + ISO strings coexist in history).
  proto._tsMs = function (m) {
    if (!m) return 0;
    const t = m.timestamp;
    if (typeof t === "number") return t > 0 ? t : 0;
    if (typeof t === "string") {
      const p = Date.parse(t);
      return Number.isNaN(p) ? 0 : p;
    }
    return 0;
  };
  proto._sortChrono = function (arr) {
    if (!Array.isArray(arr) || arr.length < 2) return arr;
    return arr
      .map((m, i) => ({ m, i }))
      .sort((a, b) => {
        const d = this._tsMs(a.m) - this._tsMs(b.m);
        return d !== 0 ? d : a.i - b.i;
      })
      .map((x) => x.m);
  };
  proto.saveHistory = function() {
    if (!this.dataDir) return;

    // ── SINGLE-WRITER DELEGATION (MISSION-A, 2026-11-12) ─────────────────
    // ROOT CAUSE THIS REMOVES: this method and TopicManager.saveTopicHistory()
    // both wrote topics/<id>/history.json, each carrying its own copy of
    // 90s-dedup / disk-merge / byte-cap / temp+rename atomic write / backup
    // rotation. Two writers, two implementations, one file — so every
    // persistence bug had to be fixed twice, and a fix on one path simply did
    // not exist on the other (the 24-commit patch train 494234052…1ae282379,
    // including one block whose own comment reads "Parity with
    // relay.saveHistory()" — the copy-paste drift, in writing).
    //
    // TopicManager.saveTopicHistory() is now the ONLY writer. It owns the
    // empty-write guard, pre-creation guard, compacted merge, identity-key
    // superset merge, byte-cap, backup rotation, atomic write AND the per-turn
    // archive append (history-projection.js — the permanent layer). This
    // method hands it the in-memory slice and nothing else.
    try {
      if (this.topicManager && this._activeTopicId && typeof this.topicManager.saveTopicHistory === "function") {
        this.topicManager.saveTopicHistory(this._activeTopicId, this.history || []);
      } else {
        // Degraded path only (topics failed to init). Same core, no copy:
        // history-writer.buildPayload() = normalize → sanitize → system-error
        // filter → identity dedup → merge-with-disk → byte-cap.
        const historyFile = getPath("chatHistory", this.dataDir);
        try {
          logger.warn("[History] topicManager unavailable — legacy chatHistory fallback engaged (save): " + historyFile);
        } catch (e2) {
          console.error("[History] topicManager unavailable — legacy chatHistory fallback engaged (save): " + historyFile + " (logger down: " + (e2 && e2.message ? e2.message : e2) + ")");
        }
        const data = hw.buildPayload(historyFile, this.history || [], {
          warn: (site) => {
            if (_firstTime("hist:" + site)) logger.warn("[Chatroom] History guard degraded (" + site + ")");
          },
        });
        if (data) {
          hw.rotateBackups(historyFile, (site) => {
            if (_firstTime("hist:" + site)) logger.warn("[Chatroom] History backup degraded (" + site + ")");
          });
          hw.writeAtomicJSON(historyFile, data);
        }
      }
      logger.debug("[Chatroom] History saved:", this.history ? this.history.length : 0, "messages");
    } catch (e) {
      console.error("[Chatroom] Save history error:", e.message);
    }
    // Wave D: auto-persist AWM + entity registry + CTR + operational state on every turn
    try {
      if (this.memorySystem?.saveActiveWorkingMemory) this.memorySystem.saveActiveWorkingMemory();
    } catch (_e) {
      // Non-blocking, but AWM failing every turn = working memory silently stops
      // surviving restarts.
      if (_firstTime("awm:save")) {
        logger.warn(
          "[Chatroom] AWM save failed — working memory will not persist:",
          _e && _e.message ? _e.message : _e,
        );
      }
    }
  }

  // ── loadHistory helpers (2026-11-18 beat, row L57) ──────────────────────
  // loadHistory() reached cognitive complexity 33 by nesting three separate
  // concerns five levels deep inside a single try: (a) which file to read,
  // (b) best-effort archival of a stale session, (c) restoring the tail.
  // Each concern now has ONE owner; loadHistory keeps only the decision order.
  function _resolveHistoryFile(dataDir, topicManager, activeTopicId) {
    if (topicManager && activeTopicId && activeTopicId !== "home") {
      return topicManager._historyFile(activeTopicId);
    }
    if (topicManager && activeTopicId === "home") {
      return topicManager._historyFile("home");
    }
    // 2026-11-08 (Boss blocker): topics failed to init — loud fallback log.
    // Legacy chat_history.json is ARCHIVED (.legacy-archived-20261108); a
    // silent fallback here would look exactly like "history disappeared".
    const historyFile = getPath("chatHistory", dataDir);
    try {
      logger.warn("[History] topicManager unavailable — legacy chatHistory fallback engaged: " + historyFile);
    } catch (e2) {
      console.error("[History] topicManager unavailable — legacy chatHistory fallback engaged: " + historyFile + " (logger down: " + (e2 && e2.message ? e2.message : e2) + ")");
    }
    return historyFile;
  }

  // Best-effort: never throws, never aborts the load. Archives the stale
  // session once per day-file, then resyncs newly installed apps (PR #90).
  function _archiveStaleSession(dataDir, allMessages, lastTs, gap, now, yar) {
    const lastDay = new Date(lastTs).toDateString();
    logger.debug(
      `[Chatroom] Long gap detected (${Math.round(gap / 60000)}min) — archiving old session, loading last 40 messages`,
    );
    try {
      const archiveFile = path.join(dataDir, `chat_history_${lastDay.replace(/\s/g, "-")}.json`);
      if (!boundary.exists(archiveFile)) {
        boundary.write(archiveFile, JSON.stringify({ messages: allMessages, archivedAt: now }, null, 2));
      }
    } catch (_) {
      /* archive is best-effort */
    }
    if (yar && typeof yar.syncNewApps === "function") yar.syncNewApps();
  }

  // Load history from disk
  proto.loadHistory = function() {
    if (!this.dataDir) return;

    try {
      const historyFile = _resolveHistoryFile(this.dataDir, this.topicManager, this._activeTopicId);
      if (!boundary.exists(historyFile)) return;

      const data = JSON.parse(boundary.read(historyFile, "utf8"));
      const allMessages = data.messages || [];

      if (allMessages.length === 0) {
        this.history = [];
        return;
      }

      // Always load last 40 messages. ACO manages context window dynamically.
      // Archiving still happens for very long gaps (disaster recovery).
      // 4 hours (archival threshold) — FIX batch143: was 4*60*60*60*1000 = 240
      // HOURS (extra *60, born 2026-08-06 relay.js extraction 13865c263); the
      // session-gap branch (archive old session + syncNewApps) never fired
      // except after 10-day silence.
      const SESSION_GAP_MS = 4 * 60 * 60 * 1000;
      const now = Date.now();
      const lastTs = allMessages[allMessages.length - 1].timestamp || 0;
      const gap = now - lastTs;

      if (gap > SESSION_GAP_MS) {
        _archiveStaleSession(this.dataDir, allMessages, lastTs, gap, now, this.yar);
      }

      // ALWAYS restore recent messages — never wipe the chat.
      // ACO V2 handles context window management dynamically.
      // GraduatedSummarizer compresses older messages automatically.
      // Users should always see their conversation continue, not a blank screen.
      this.history = allMessages.slice(-40);
      logger.debug(
        `[Chatroom] History restored: ${this.history.length} messages (gap ${Math.round(gap / 60000)}min)`,
      );
    } catch (e) {
      logger.debug("[Chatroom] No history to load:", e.message);
      this.history = [];
    }
  };

  // Register a channel (Telegram, Discord, Desktop)
  proto.registerChannel = function(channelName, handler, options = {}) {
    // active=false → register a silent noop so the channel slot exists but produces zero noise
    const active = options.active !== false;
    this.messageHandlers.set(channelName, active ? handler : async () => {});
    if (active) {
      logger.debug(`[Chatroom] Channel registered: ${channelName}`);
    }
    // Suppress startup log for inactive channels — they'll be listed in debug mode only
  }

  /** @deprecated Alias for registerChannel — kept for test harness backward compatibility (BUG-001 fix 2026-03-30) */
  proto.registerMessageHandler = function(channelName, handler, options = {}) {
    return this.registerChannel(channelName, handler, options);
  }

  // ── Send command response to desktop + originating channel ──────────────────
  // Phase 2 fix: command responses were only going to desktop (broadcastToDesktop).
  // Now they reach the originating channel (Telegram, Discord, Slack, etc.) too.
  proto._sendCommandResponse = async function(originChannel, text) {
    // Always send to desktop
    await this.broadcastToDesktop({ text, sender: "System", isAI: true, timestamp: Date.now() });
    // Also send to the originating non-desktop channel
    if (originChannel && originChannel !== "__desktop_ui__" && originChannel !== "desktop") {
      const handler = this.messageHandlers.get(originChannel);
      if (handler) {
        try {
          await handler(text);
        } catch (e) {
          console.warn(`[Relay] _sendCommandResponse: failed to reach ${originChannel}:`, e.message);
        }
      }
    }
  }

  // Send message TO a specific channel
  // ── Send text to ALL active non-desktop channels ────────────────────────────
  // FIX 2026-09-05: this method was CALLED by relay.js learning-event wiring but
  // never DEFINED anywhere — every learning toast was a silent no-op (optional
  // chaining swallowed it). Now defined: fans a short system notice out to every
  // registered non-desktop channel, best-effort.
  proto._sendToAllChannels = async function(text, opts = {}) {
    if (!text) return;
    for (const [ch, handler] of this.messageHandlers) {
      if (ch === "desktop") continue;
      try {
        await handler(opts && opts.isSystemNotification ? "\u{1F4A1} " + text : text);
      } catch (_) {
        /* best-effort — one channel failing must not block the rest */
      }
    }
  };

  // ── Send message TO a specific channel ─────────────────────────────────────
  proto.sendToChannel = async function(channelName, message) {
    const handler = this.messageHandlers.get(channelName);
    if (handler) {
      try {
        await handler(message);
        logger.debug(`[Chatroom] Sent to ${channelName}`);
      } catch (e) {
        console.error(`[Chatroom] Send error (${channelName}):`, e.message);
      }
    }
  }

  // ── Send runtime (non-AI) response to desktop + history + return result ─────
  // Replaces the 15-line broadcastToDesktop + history.push + saveHistory + return
  // pattern that was duplicated ~13 times inside _processMessage.
  // Returns the result object so callers can: return this._sendRuntimeResponse(...)
  proto._sendRuntimeResponse = async function(text, opts = {}) {
    const sender = opts.sender || this.config?.personality?.aiName || "YOY AI";
    const extras = {};
    if (opts.runtimeTaskId != null) extras.runtimeTaskId = opts.runtimeTaskId;
    if (opts.attachments) extras.attachments = opts.attachments;
    if (opts.toolCalls) extras.toolCalls = opts.toolCalls;
    // Broadcast to non-desktop channels if provided
    if (opts.broadcastToChannels) {
      logger.debug(
        "[Chatroom] Channel loop firing for response, handlers:",
        [...this.messageHandlers.keys()].join(","),
        "phoneResponse length:",
        String(text || "").length,
      );
      for (const [ch, handler] of this.messageHandlers) {
        if (ch === "desktop") continue;
        try {
          await handler(text);
        } catch (_e) {
          // A broken channel used to swallow whole-response delivery with no
          // trace. Per-channel dedupe: a dead channel logs once, not per turn.
          if (_firstTime(`channel:${ch}`)) {
            logger.warn(
              `[Chatroom] Channel handler "${ch}" failed while delivering response:`,
              _e && _e.message ? _e.message : _e,
            );
          }
        }
      }
    }
    // Send to desktop
    await this.broadcastToDesktop({
      text,
      sender,
      isAI: true,
      timestamp: Date.now(),
      provider: "runtime",
      model: "direct-assist",
      latencyMs: null,
      toolCalls: [],
      failovers: [],
      ...extras,
    });
    // Track in history — topic-bound if caller passed an explicit ref (parallel-safe).
    // Defaults to the active topic's in-memory history (legacy callers).
    const _histRef = opts.historyRef || this.history;
    _histRef.push({ role: "assistant", channel: "ai", text, timestamp: Date.now() });
    if (opts.topicId && this.topicManager) {
      this.topicManager.saveTopicHistory(opts.topicId, _histRef);
    } else {
      this.saveHistory();
    }
    return {
      success: true,
      response: text,
      provider: "runtime",
      model: "direct-assist",
      latencyMs: null,
      toolCalls: [],
      failovers: [],
      ...extras,
    };
  }

  // Broadcast message to ALL channels (including desktop)
  proto.broadcastToAll = async function(message, excludeChannel = null) {
    for (const [channelName, handler] of this.messageHandlers) {
      if (channelName === excludeChannel) continue;
      try {
        await handler(message);
      } catch (e) {
        console.error(`[Chatroom] Broadcast error (${channelName}):`, e.message);
      }
    }
    // FIX: Also deliver to desktop so error messages appear in the chatroom,
    // not just Telegram. Previously broadcastToAll skipped desktop entirely.
    if (excludeChannel !== "desktop") {
      try {
        await this.broadcastToDesktop({
          text: message.text || message,
          sender: message.sender || "System",
          isAI: message.isAI !== undefined ? message.isAI : true,
          timestamp: message.timestamp || Date.now(),
          topicId: this._currentRequestTopicId || this._activeTopicId || undefined,
        });
      } catch (_e) {
        // Desktop absent is normal (headless/CLI); a real failure is not. One
        // warn per process keeps the distinction without per-message noise.
        if (_firstTime("broadcast:desktop")) {
          logger.warn(
            "[Chatroom] broadcastToDesktop failed — system message not shown in UI:",
            _e && _e.message ? _e.message : _e,
          );
        }
      }
    }
  }

  // ── abortCurrentMission() — public method for IPC abort-mission handler

}

module.exports = { applyChannelMethods };
