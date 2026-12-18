/**
 * [AME Cycle 244] Coding-assistant dynamic-inject arm — extracted VERBATIM from agent.js
 * setDynamicInjectCallback coding arm (L1781-1790 pre-extraction).
 * Factory pattern per C237 desktop-crossover / C239 app-control-inject / C241 browser-inject /
 * C242 user-browser-inject / C243 desktop-inject. Receives everything as params — zero new coupling.
 */
"use strict";

const logger = require("../logger"); // MUST be same instance as agent.js (C239 lesson)
const { bindRunSignalTool } = require("./run-signal"); // [P3-180] injected tools carry the calling run's abortSignal

/**
 * makeInjectCoding(tools, injected, CODING_ASSISTANT_TOOLS)
 * Returns arm executor: injects coding tool defs into live tools map, logs injection count.
 */
function makeInjectCoding(tools, injected, CODING_ASSISTANT_TOOLS) {
  return function injectCoding() {
    for (const [name, def] of Object.entries(CODING_ASSISTANT_TOOLS)) {
      if (!tools[name]) {
        tools[name] = bindRunSignalTool(def);
        injected.push(name);
      }
    }
    logger.debug(`[SDK:Agent] 🔧 Coding assistant injected: ${injected.length} tools`);
  };
}

module.exports = { makeInjectCoding };
