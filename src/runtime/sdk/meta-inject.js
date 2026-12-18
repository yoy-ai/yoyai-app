/**
 * [deep-audit w56] Meta-tool dynamic-inject arm.
 * Factory pattern per C237 desktop-crossover / C241 browser-inject / C244 coding-inject: everything arrives as
 * params, no new coupling. The group holds self-reflection tools (challenge_decision / search_failures /
 * list_action_recipes) — long-standing executor arms that no catalog declared until now.
 */
"use strict";

const logger = require("../logger"); // same instance as agent.js (C239 lesson)
const { bindRunSignalTool } = require("./run-signal");

function makeInjectMeta(tools, injected, META_AGENT_TOOLS) {
  return function injectMeta() {
    for (const [name, def] of Object.entries(META_AGENT_TOOLS)) {
      if (!tools[name]) {
        tools[name] = bindRunSignalTool(def);
        injected.push(name);
      }
    }
    logger.debug(`[SDK:Agent] 🧠 Meta tools injected: ${injected.length} tools`);
  };
}

module.exports = { makeInjectMeta };
