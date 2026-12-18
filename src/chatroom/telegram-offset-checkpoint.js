// telegram-offset-checkpoint.js
// Offset + dedup-seed persistence, LIFTED 2026-11-01 out of telegram.js to put
// the head back under the r37 G5 red line (40,960B): the P0 backlog guard
// (7b6c2017d) added 2,017B and pushed the head to 42,308B, which is red.
// Same prototype-wiring mixin house style as telegram-poll-lock.js, so the
// method bodies stay byte-verbatim — only the header line changed shape.
//
// Phantom-replay fix (2026-09-11): persist `offset` + the recently processed
// update_ids so a restarted instance resumes where it left off instead of
// replaying the whole Telegram 24h backlog as fresh messages.

const chatroomFs = require("./chatroom-fs");
const logger = require("../runtime/logger.js");
const { writeFileAtomicSync } = require("../runtime/util/atomic-write");

function applyTelegramOffsetCheckpoint(TelegramHandler) {
  // ---- Offset checkpoint persistence ----
  // Phantom-replay fix (2026-09-11): persist offset + recently processed
  // update_ids so a restarted instance resumes where it left off instead
  // of replaying the whole Telegram 24h backlog as fresh messages.
  TelegramHandler.prototype._offsetCheckpointPath = function () {
    try {
      const { getPath, getDataDir } = require("../runtime/paths");
      const dataDir = this.relay && this.relay.dataDir ? this.relay.dataDir : getDataDir();
      if (!dataDir) return null;
      return getPath("apiHealth", dataDir).replace(/api-health-state\.json$/, "telegram-offset.json");
    } catch (_) {
      return null;
    }
  };

  TelegramHandler.prototype._loadOffsetCheckpoint = function () {
    try {
      const p = this._offsetCheckpointPath();
      if (!p) return;
      if (!chatroomFs.existsSync(p)) return;
      const d = JSON.parse(chatroomFs.readFileSync(p, "utf8"));
      if (Number.isInteger(d.offset) && d.offset > 0) {
        this.offset = d.offset;
        logger.debug(`[Telegram] Offset checkpoint restored: ${d.offset} — skipping already-confirmed updates`);
      }
      if (Array.isArray(d.updateIds)) {
        for (const id of d.updateIds) this.processedMessages.add(id);
        logger.debug(`[Telegram] Restored ${d.updateIds.length} processed update_ids (dedup seed)`);
      }
    } catch (e) {
      logger.debug("[Telegram] Offset checkpoint load failed (fresh start): " + e.message);
    }
  };

  TelegramHandler.prototype._saveOffsetCheckpoint = function (force) {
    try {
      const now = Date.now();
      if (!force && this._lastOffsetSave && now - this._lastOffsetSave < 2000) return; // throttle 2s
      this._lastOffsetSave = now;
      const p = this._offsetCheckpointPath();
      if (!p || !this.offset) return;
      const ids = Array.from(this.processedMessages).slice(-500); // rolling window
      // Atomic replace via the shared owner (w1116 tmp-owner ratchet, debt row
      // 263). History: the payload was first written straight to the FINAL path
      // — a crash mid-write left torn JSON and _loadOffsetCheckpoint treats ANY
      // parse error as "fresh start", so the phantom replay this module exists
      // to prevent could return silently. The tmp+rename fix that followed
      // minted a FIXED local temp (target path plus a .tmp suffix): two concurrent saves share it,
      // so the rename loser died ENOENT (r02 class). The owner mints a
      // per-call unique temp (pid+ts+random), does the rename and self-cleans
      // — the naming rule lives in ONE place, not re-derived per call site.
      writeFileAtomicSync(p, JSON.stringify({ offset: this.offset, updateIds: ids, ts: now }));
    } catch (_saveErr) {
      // Best-effort by design — never break polling. Was `catch (_) {}`: a write
      // failing EVERY time (read-only dir, full disk) looked exactly like success,
      // so the replay guard could be dead for weeks with no trail anywhere.
      logger.debug(`[Telegram] Offset checkpoint save failed: ${_saveErr?.message || _saveErr}`);
    }
  };
}

module.exports = { applyTelegramOffsetCheckpoint };
