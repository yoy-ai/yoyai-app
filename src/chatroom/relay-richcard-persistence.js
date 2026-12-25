// relay-richcard-persistence.js — AME C634 (2026-11-06)
// Carved byte-verbatim from relay.js L804-865 @ pin 96ee93025 (v1.5.214 trio).
// Precedent: applyTopicsMixin — fn takes the CLASS, sets cls.prototype itself (r02).
const logger = require("../runtime/logger");
const { BrowserWindow } = require("electron");

function applyRichCardPersistence(ChatroomRelay) {
  // ═══════════════════════════════════════════════════════════════════════════
  // v1.5.214 RICH CARD PERSISTENCE — history re-hydration on restart
  // ═══════════════════════════════════════════════════════════════════════════
  // Rich cards (reports/charts/files) were fire-and-forget DOM events — restarting
  // lost them. Now: every rich-card-ready / tool-file-ready emission records a
  // lightweight METADATA entry (path/size/ext only — files stay on disk, never
  // duplicated) into _pendingRichCards. When the assistant message is pushed to
  // history, the pending entries are attached as msg.richCards, persisted via the
  // existing saveHistory(), and re-rendered on boot by the renderer restore loop.
  // R16 pass 2: honest delivery status — when every push channel fails, tell the user
  // where the file lives instead of letting it vanish silently. Never throws.
  ChatroomRelay.prototype._notifyDeliveryFailure = async function (fileName, filePath) {
    try {
      const _msg = `⚠️ Could not deliver "${fileName}" to Telegram — file is saved locally at:\n${filePath}`;
      logger.warn(`[Relay] ${_msg.replace(/\n/g, " ")}`);
      if (this.telegramRef?.send) await this.telegramRef.send(_msg).catch((_e) => logger.debug("[Relay] richcard notify-send failed:", _e?.message));
      const _wins = (typeof BrowserWindow !== "undefined" && BrowserWindow.getAllWindows()) || [];
      if (_wins.length > 0) _wins[0].webContents.send("delivery-failure", { fileName, filePath });
    } catch (_e) {
      logger.debug("[Relay] delivery-failure notice error:", _e.message);
    }
  };

  ChatroomRelay.prototype._recordRichCardForHistory = function (entry) {
    try {
      if (!entry?.filePath) return;
      if (!this._pendingRichCards) this._pendingRichCards = [];
      // Dedup by path within the same turn
      if (this._pendingRichCards.some((c) => c.filePath === entry.filePath)) return;
      this._pendingRichCards.push({
        kind: entry.kind || "file", // file | image | chart | document
        fileName: entry.fileName || require("path").basename(entry.filePath),
        filePath: entry.filePath,
        ext: entry.ext || "",
        size: entry.size || 0,
        ts: Date.now(),
      });
    } catch (_e) {
      logger.debug("[Relay] rich-card record skipped:", _e?.message);
    }
  };

  ChatroomRelay.prototype._flushRichCardsIntoLastAssistant = function (histRef) {
    try {
      const arr = histRef || this.history;
      if (!Array.isArray(arr) || arr.length === 0) return;
      // Find the most recent assistant message (scan from end)
      for (let i = arr.length - 1; i >= 0; i--) {
        if (arr[i] && arr[i].role === "assistant") {
          if (this._pendingRichCards && this._pendingRichCards.length > 0) {
            if (!Array.isArray(arr[i].richCards)) arr[i].richCards = [];
            arr[i].richCards.push(...this._pendingRichCards);
          }
          this._pendingRichCards = []; // clear after attach regardless
          return;
        }
      }
      // No assistant message yet (edge: cards before first response) — keep pending
    } catch (_e) {
      logger.debug("[Relay] rich-card flush skipped:", _e?.message);
    }
  };
  // [2026-12-24] ONE CARD PER FILE PATH (Boss: the same report/diagram showed up
  // as several cards in chat). A re-delivery for a path that already has a card
  // in history is an UPDATE of that deliverable, not a new one — the file on disk
  // is the same path, so the newest card is the accurate one. Appended AFTER the
  // verbatim trio band on purpose: the r151 byte-lineage pin must stay exact.
  const _baseFlush = ChatroomRelay.prototype._flushRichCardsIntoLastAssistant;
  ChatroomRelay.prototype._flushRichCardsIntoLastAssistant = function (histRef) {
    const _res = _baseFlush.call(this, histRef);
    try {
      const arr = histRef || this.history;
      if (Array.isArray(arr)) {
        const seen = new Set();
        for (let i = arr.length - 1; i >= 0; i--) {
          const m = arr[i];
          if (!m || !Array.isArray(m.richCards) || m.richCards.length === 0) continue;
          const kept = [];
          for (let k = m.richCards.length - 1; k >= 0; k--) {
            const c = m.richCards[k];
            const fp = c && c.filePath;
            if (fp) {
              if (seen.has(fp)) continue; // older card for a path already kept
              seen.add(fp);
            }
            kept.unshift(c);
          }
          if (kept.length !== m.richCards.length) m.richCards = kept;
        }
      }
    } catch (_e) {
      logger.debug("[Relay] rich-card history prune skipped:", _e?.message);
    }
    return _res;
  };
}

module.exports = { applyRichCardPersistence };
