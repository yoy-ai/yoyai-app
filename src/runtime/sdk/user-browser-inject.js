/**
 * [AME Cycle 242] User-browser-agent dynamic-inject arm — extracted VERBATIM from agent.js
 * setDynamicInjectCallback user_browser arm (L1759-1773 pre-extraction).
 * Factory pattern per C237 desktop-crossover / C239 app-control-inject / C241 browser-inject.
 * Receives everything as params — zero new coupling to agent.js internals.
 */
"use strict";

const logger = require("../logger"); // MUST be same instance as agent.js (C239 lesson)
const { bindRunSignalTool } = require("./run-signal"); // [P3-180] injected tools carry the calling run's abortSignal

/**
 * makeInjectUserBrowser(tools, injected, BROWSER_AGENT_TOOLS, injectDesktopCrossover)
 * Returns arm executor: injects browser tool defs into live tools map,
 * cross-activates desktop-crossover (OS dialogs), logs injection count.
 */
function makeInjectUserBrowser(tools, injected, BROWSER_AGENT_TOOLS, injectDesktopCrossover) {
  return function injectUserBrowser() {
    for (const [name, def] of Object.entries(BROWSER_AGENT_TOOLS)) {
      if (!tools[name]) {
        tools[name] = bindRunSignalTool(def);
        injected.push(name);
      }
    }
    // Cross-activate: user browser tasks also encounter OS dialogs
    injectDesktopCrossover();
    logger.debug(`[SDK:Agent] 🌐 User browser agent injected: ${injected.length} tools (includes desktop crossover)`);
  };
}

module.exports = { makeInjectUserBrowser };
