/* Extracted from file-ops-tools.js — AME C486 monster-file campaign (2026-10-31).
 * [AME C591] timeout/diag helper band (L15-328 @ 2258be8e5) -> ./shell-timeout-diag-family.js
 * [AME C592] applyShellRunMixin engine band (L33-566 @ ca4940e4a, 534L) -> ./shell-exec-engine-family.js
 * This file is now a pure re-export facade (consumer: file-ops-tools.js L33/L129). */
const {
  _normalizeTimedCmd,
  _noteShellTimeout,
  _buildShellTimeoutMessage,
  _clampDiag,
  _cmdSignature,
} = require("./shell-timeout-diag-family");
const { applyShellRunMixin } = require("./shell-exec-engine-family");

module.exports = {
  applyShellRunMixin,
  _normalizeTimedCmd,
  _noteShellTimeout,
  _buildShellTimeoutMessage,
  _clampDiag,
  _cmdSignature,
};
