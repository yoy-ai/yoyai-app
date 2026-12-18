/**
 * [AME Cycle 245] Meta-tools registry + core-count debug log — extracted VERBATIM from agent.js
 * _runInner metaTools block (L1788-1797 pre-extraction).
 * Factory idiom per C237/C239/C241/C242/C243/C244 inject modules. Zero new coupling:
 * META_TOOLS is the static 6-tool registry; logCoreToolCounts takes the live tools map.
 */
"use strict";

const logger = require("../logger"); // MUST be same instance as agent.js (C239 lesson)

/**
 * META_TOOLS — dynamic-injection meta tool names.
 */
const META_TOOLS = [
  "automate_browser",
  "automate_desktop",
  "control_any_app",
  "control_user_browser",
  "email_assistant",
  "calendar_assistant",
];

/**
 * logCoreToolCounts(tools) — logs core vs meta-tool counts (dynamic injection ready).
 */
function logCoreToolCounts(tools) {
  const coreCount = Object.keys(tools).filter((k) => !META_TOOLS.includes(k)).length;
  logger.debug(`[SDK:Agent] 🔧 Core: ${coreCount} tools + ${META_TOOLS.length} meta-tools (dynamic injection ready)`);
}

module.exports = { META_TOOLS, logCoreToolCounts };
