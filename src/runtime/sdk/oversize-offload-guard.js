"use strict";
// ── PRE-FLIGHT OVERSIZE GUARD (ROOT CAUSE FIX 2026-09-19) ───────────────
// Oversized pastes used to be sent anyway; the provider rejected them and
// the turn died with no usable reply. Design owner: offloadOversizeMessage
// (aco.js) — the live message is never cut; oversized content is written to
// a workspace artifact and only the pointer + preview travels on the wire.
// Extracted from agent.js by AME C294.
const path = require("path");
const logger = require("../logger");
const { offloadOversizeMessage } = require("./aco");
const { DEFAULT_CONTEXT_WINDOW } = require("./context-defaults");
const { getPath } = require("../paths"); // CI-RED 2026-10-25: yoy/no-hardcoded-data-paths (first real sync-check red after Actions revival)

/**
 * Apply the pre-flight oversize offload guard to the CURRENT message.
 * Pure w.r.t. agent state — returns the offload result or null (no string
 * content). Call-site keeps ownership of allMessages mutation and
 * this._lastOversizeGuard bookkeeping.
 */
function applyOversizeOffloadGuard({ content, budgetChars, contextWindow, dataDir }) {
  if (typeof content !== "string") return null;
  // Budget default: ~4 chars per token when ACO did not supply one.
  // [CTX-1M 2026-11-09] was `|| 200000` - the last bare 200K default in prod.
  // On an unknown 1M model this sized the oversize threshold 5x too small and
  // offloaded messages that would have fitted, costing the model real content.
  const _budgetChars = budgetChars || Math.floor((contextWindow || DEFAULT_CONTEXT_WINDOW) * 0.75 * 4);
  const _artifactDir = dataDir ? path.join(getPath("workspace", dataDir), "oversize") : null;
  const _guarded = offloadOversizeMessage(content, _budgetChars, _artifactDir);
  if (_guarded.offloaded) {
    logger.warn(
      `[SDK:Agent] 📂 Oversize message OFFLOADED (never truncated): ${_guarded.originalChars.toLocaleString()} chars → artifact ${_guarded.artifactPath}`,
    );
  } else if (_guarded.truncated) {
    logger.warn(
      `[SDK:Agent] ✂️ Oversize LAST-RESORT cut (artifact write failed): ${_guarded.originalChars.toLocaleString()} → ${_guarded.keptChars.toLocaleString()} chars`,
    );
  }
  return _guarded;
}

module.exports = { applyOversizeOffloadGuard };
