/**
 * relay-slash-welcome-family.js — [AME C664] /start + /reset welcome family.
 * Byte-verbatim zone cut from relay-slash-commands.js L38-115 @ git ed8473107
 * (C664 baseline, zone sha256-105f9bf2503af605) — fifth split of the slash deck (C33 topic,
 * C139 stats, C663 language, C664 welcome). Zero behavioral delta: same handler
 * code, same dispatcher-delegate contract (C33 pattern): invoked as
 *   applySlashWelcomeMethods.call(relay, msgText, channelName)
 * from inside the async slash dispatcher; returns { success, response } when
 * handled, undefined = fall through. Zone body byte-verbatim (this = relay).
 */
const chatroomFs = require("./chatroom-fs");
const fs = require("fs");
const path = require("path");
const logger = require("../runtime/logger");

// ── Message shapes (epoch A1, 2026-11-19) ────────────────────────────────────
// Lifted out of the /start branch so the handler expresses intent instead of concatenation. Strings, order and
// newlines are identical to the pre-epoch concatenation; the two greetings and the quick line are the only inputs.
const WELCOME_FRESH_GREETING = `\u{1F44B} **Welcome to YOY AI!**\n\nI'm your personal AI — always there, always on your side.\n\n`;
const WELCOME_BACK_GREETING = `\u{1F44B} **Welcome back!**\n\n`;
const WELCOME_QUICK_LINE = `\`/help\` — commands · \`/newtopic <name>\` — new topic · \`/model\` — switch AI · \`/status\` — status`;
const WELCOME_FRESH_BODY =
  `**Quick Start:**\n` +
  `Just talk to me — no commands needed. I handle tasks, research, files, and more.\n\n` +
  `**Popular Commands:**\n` +
  `\`/help\` — Full command list\n` +
  `\`/newtopic <name>\` — Start a new topic\n` +
  `\`/model\` — Show/switch AI model\n` +
  `\`/status\` — System status\n\n` +
  `\u{1F916} YOY AI — Your person, always there.`;

/** The /start reply for a first-time vs returning user. */
function buildStartMessage(isFresh) {
  return isFresh
    ? WELCOME_FRESH_GREETING + WELCOME_FRESH_BODY
    : WELCOME_BACK_GREETING + WELCOME_QUICK_LINE;
}

async function applySlashWelcomeMethods(msgText, channelName) {
    // ── /start — Welcome + command overview (Telegram bot convention) ─────────
    if (msgText === "/start") {
      // Distinguish first-time user (empty history + no topics beyond HOME) from returning user
      const _topicCount = this._topics ? Object.keys(this._topics).length : 1;
      const _isFresh = this.history.length === 0 && _topicCount <= 1;
      const startMsg = buildStartMessage(_isFresh);
      await this._sendCommandResponse(channelName, startMsg);
      return { success: true, response: startMsg };
    }

    if (msgText === "/reset" || msgText === "/clear") {
      // Smart reset: save snapshot first (unless history is empty)
      // TOPIC ISOLATION: snapshot goes to the CURRENT topic's wakeup file (not global)
      if (this.history.length > 0) {
        await this._saveContextSnapshot({
          reason: "reset-command",
          topicId: this._activeTopicId || "home",
          historyRef: this.history,
        });
      }
      this._autoResetFired = false; // Allow future auto-reset again
      this.history = [];
      this.recentAssetHandles = [];
      this.recentlyMentionedFiles = []; // v1.5.151: Clear tracked files on reset
      // [Removed] RuntimeModelProfiler — class no longer exists (Wave 1 cleanup), field never read
      // [Wave 1 Cleanup] Removed: USAPAssembler and ContextManager reinit — unified through SDK context.js
      this.sessionManager.resetSession(); // v1.5.106: Reset session
      this.sessionSummary = null;
      this.sessionContext = null;
      // [Wave 1 Cleanup] Removed: duplicate ContextManager reinit
      if (this.memorySystem?.resetActiveWorkingMemory) {
        try {
          this.memorySystem.resetActiveWorkingMemory({
            preserveProject: false,
            preserveSkills: false,
            preserveSession: false,
          });
        } catch (e) {
          logger.debug("[Chatroom] Active working memory reset error:", e.message);
        }
      }
      // Clear history file on disk
      try {
        const histFile = path.join(this.dataDir || ".", "chat_history.json");
        if (chatroomFs.existsSync(histFile)) chatroomFs.unlinkSync(histFile);
      } catch (e) {
        if (global.YOY_DEBUG) console.warn("[catch]", e?.message ? e.message : String(e).slice(0, 80));
      }
      // Purge any memory_write entries saved during this session (prevents context leak)
      let purgedCount = 0;
      try {
        const { purgeSessionMemories } = require("../runtime/sdk/tools");
        purgedCount = purgeSessionMemories();
      } catch (e) {
        logger.debug("[Chatroom] Session memory purge error:", e.message);
      }
      logger.debug("[Chatroom] History cleared by /reset command");
      const resetMsg =
        purgedCount > 0
          ? `\u{1F504} Context reset — history cleared and snapshot saved to memory. ${purgedCount} session memory item(s) also cleared. Ready for a fresh start!`
          : `\u{1F504} Context reset — history cleared and snapshot saved to memory. Ready for a fresh start!`;
      await this._sendCommandResponse(channelName, resetMsg);
      return { success: true, response: resetMsg };
    }
}

module.exports = { applySlashWelcomeMethods };
