"use strict";
/**
 * YOY SDK Runtime — Tool Facade (slimmed from 5,720-line megafile, AME Cycle 6 2026-10-17)
 * AME u211: wiring tables + composition functions lifted byte-verbatim into ./tools/*.js.
 * Remaining here: public exports wiring + getFileManager.
 *
 * Moved out: mutable wiring state → ./tool-state.js (live getters via S)
 *            122 tool definitions → ./tool-defs.js
 *            tables → ./tools/tool-tables-tier.js + ./tools/tool-tables-agents.js
 *            group builder → ./tools/tool-groups.js
 *            tier composition → ./tools/tool-composition.js
 */

const {
  S,
  setExecutor,
  setSpecialists,
  setDynamicInjectCallback,
  setDCITools,
  purgeSessionMemories,
} = require("./tool-state");
const { toolsForTier } = require("./tools/tool-composition");
const {
  TOOLS_TIER1,
  BROWSER_AGENT_TOOLS,
  DESKTOP_AGENT_TOOLS,
  CODING_ASSISTANT_TOOLS,
  EMAIL_AGENT_TOOLS,
  CALENDAR_AGENT_TOOLS,
  META_AGENT_TOOLS,
} = require("./tools/tool-tables-tier");
const { TOOLS_CORE } = require("./tools/tool-tables-agents");

/** Expose FileManager singleton for USAP unified knowledge retrieval */
function getFileManager() {
  return S._fileManager;
}

module.exports = {
  setExecutor,
  setSpecialists,
  toolsForTier,
  purgeSessionMemories,
  TOOLS_TIER1,
  TOOLS_CORE,
  BROWSER_AGENT_TOOLS,
  DESKTOP_AGENT_TOOLS,
  EMAIL_AGENT_TOOLS,
  CALENDAR_AGENT_TOOLS,
  CODING_ASSISTANT_TOOLS,
  META_AGENT_TOOLS,
  setDynamicInjectCallback,
  setDCITools,
};
