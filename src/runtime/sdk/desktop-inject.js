/**
 * [AME Cycle 243] Desktop-agent dynamic-inject arm — extracted VERBATIM from agent.js
 * setDynamicInjectCallback desktop arm (L1751-1759 pre-extraction).
 * Factory pattern per C237 desktop-crossover / C239 app-control-inject / C241 browser-inject / C242 user-browser-inject.
 * Receives everything as params — zero new coupling to agent.js internals.
 */
"use strict";

const logger = require("../logger"); // MUST be same instance as agent.js (C239 lesson)
const { bindRunSignalTool } = require("./run-signal"); // [P3-180] injected tools carry the calling run's abortSignal

/**
 * makeInjectDesktop(tools, injected, DESKTOP_AGENT_TOOLS)
 * Returns arm executor: injects desktop tool defs into live tools map, logs injection count.
 */
function makeInjectDesktop(tools, injected, DESKTOP_AGENT_TOOLS) {
  return function injectDesktop() {
    for (const [name, def] of Object.entries(DESKTOP_AGENT_TOOLS)) {
      if (!tools[name]) {
        tools[name] = bindRunSignalTool(def);
        injected.push(name);
      }
    }
    logger.debug(`[SDK:Agent] 🖥️ Desktop agent injected: ${injected.length} tools`);
  };
}

module.exports = { makeInjectDesktop };
