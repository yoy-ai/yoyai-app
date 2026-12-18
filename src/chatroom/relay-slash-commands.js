// relay-slash-commands.js — Slash command dispatcher (thin parse + table lookup)
// Applied as a mixin to the ChatroomRelay class.
// debt 7.5 / COMPLEXITY BATCH 2: _handleSlashCommands was a 193-pt cognitive-
// complexity if-chain. The 11 inline command bodies now live byte-verbatim in
// ./relay-slash-command-table.js as proto methods, and dispatch is data-driven
// off SLASH_COMMAND_TABLE (first match wins, delegates fall through on
// undefined — the C33/C139/C663/C664 contract preserved: handlers via the table,
// family delegates via the pinned call sites below the loop).

const { applySlashTopicMethods } = require("./relay-slash-topic-methods.js"); // AME C33 topic+memory+selftest split
const { applySlashFormatHelpers } = require("./relay-slash-format-helpers.js"); // AME u275 seam-1
const { applySlashCommandTable, SLASH_COMMAND_TABLE, _CONFIRM_WINDOW } = require("./relay-slash-command-table.js"); // debt 7.5 dispatch table + lifted handlers
const { applySlashWelcomeMethods } = require("./relay-slash-welcome-family.js"); // AME C664
const { applySlashLanguageMethods } = require("./relay-slash-language-family.js"); // AME C663
const { applySlashStatsMethods } = require("./relay-slash-stats.js"); // AME C139 /model+/usage stats family split

// Desktop-only admin commands; /restart is remote-allowed (confirm-gated in its handler)
const _ADMIN_COMMANDS = ["/selftest", "/heal"];

function _rowMatches(row, msgText) {
  if (row.match && row.match.some((c) => msgText === c)) return true;
  if (row.prefix && msgText.startsWith(row.prefix)) return true;
  return false;
}

function applySlashCommands(proto) {
  applySlashTopicMethods(proto, { _CONFIRM_WINDOW });

  applySlashFormatHelpers(proto); // AME u275 seam-1: format-helper zone lifted byte-verbatim to relay-slash-format-helpers.js

  applySlashCommandTable(proto); // debt 7.5: installs the 11 _slash* handler methods

  /**
   * Handle slash commands. Returns { handled: true, result } or { handled: false }.
   */
  proto._handleSlashCommands = async function (channelName, messageData) {
    const msgText = (messageData.text || "").trim();
    const _isDesktop = channelName === "desktop";
    if (!_isDesktop && _ADMIN_COMMANDS.some((c) => msgText === c || msgText.startsWith(c.replace(" hard", "")))) {
      const adminBlock = "🔒 That command is only available on desktop for security.";
      await this._sendCommandResponse(channelName, adminBlock);
      return { success: false, response: adminBlock };
    }

    // [Removed /compact] - ACO handles context management automatically.

    for (const row of SLASH_COMMAND_TABLE) {
      if (!_rowMatches(row, msgText)) continue;
      return this[row.handler].call(this, channelName, messageData, msgText, _isDesktop);
    }

    // ── /start + /reset welcome family lives in ./relay-slash-welcome-family.js (AME C664 split)
    // Delegate contract: { success, response } = handled; undefined = fall through (C33 pattern).
    const welcomeRes = await applySlashWelcomeMethods.call(this, msgText, channelName);
    if (welcomeRes !== undefined) return welcomeRes;

    // ── /language family lives in ./relay-slash-language-family.js (AME C663 split)
    // Delegate contract: { success, response } = handled; undefined = fall through (C33 pattern).
    const langRes = await applySlashLanguageMethods.call(this, msgText, channelName);
    if (langRes !== undefined) return langRes;

    // ── /model + /usage family lives in ./relay-slash-stats.js (AME C139 split)
    // Delegate contract: { success, response } = handled; undefined = fall through (C33 pattern).
    const statsRes = await applySlashStatsMethods.call(this, msgText, channelName);
    if (statsRes !== undefined) return statsRes;

    // ── Topic + memory + selftest command family lives in ./relay-slash-topic-methods.js (AME Cycle 33 split)
    // Delegate contract: { success, response } = handled; undefined = fall through to the footer below
    // (/selftest mutates messageData.text and returns undefined so relay.js keeps processing it).
    const topicRes = await this._handleTopicCommands(channelName, messageData);
    if (topicRes !== undefined) return topicRes;

    // If we reach here, no slash command matched
    return { handled: false };
  };

  // Pre-AI gate (C66 2026-11-18, row 5.0 CC knife): confirm-gate init + v1.5.92
  // dispatch. Returns the handler result when matched, undefined to fall through.
  // _CONFIRM_WINDOW is owned by relay-slash-command-table.js (host copy was a dead dup).
  proto._pmSlashCommandGate = async function (channelName, messageData) {
    if (!this._confirmGates) this._confirmGates = {};
    const _cmdResult = await this._handleSlashCommands(channelName, messageData);
    // Only the no-match path returns { handled: false }; anything else is handled.
    if (_cmdResult && _cmdResult.handled !== false) return _cmdResult;
    return undefined;
  };
}

module.exports = { applySlashCommands };
