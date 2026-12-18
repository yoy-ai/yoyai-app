/**
 * [AME Cycle 297] Email + calendar dynamic-inject arms — extracted VERBATIM from agent.js
 * setDynamicInjectCallback email arm (L1148-1156) + calendar arm (L1158-1166) pre-extraction.
 * Factory pattern per C237 desktop-crossover / C239 app-control-inject / C241 browser-inject /
 * C242 user-browser-inject / C243 desktop-inject / C244 coding-inject.
 * Receives everything as params — zero new coupling.
 */
"use strict";

const logger = require("../logger"); // MUST be same instance as agent.js (C239 lesson)
const { bindRunSignalTool } = require("./run-signal"); // [P3-180] injected tools carry the calling run's abortSignal

/**
 * makeInjectEmail(tools, injected, EMAIL_AGENT_TOOLS)
 * Returns arm executor: injects email tool defs into live tools map, logs injection count.
 */
function makeInjectEmail(tools, injected, EMAIL_AGENT_TOOLS) {
  return function injectEmail() {
    for (const [name, def] of Object.entries(EMAIL_AGENT_TOOLS)) {
      if (!tools[name]) {
        tools[name] = bindRunSignalTool(def);
        injected.push(name);
      }
    }
    logger.debug(`[SDK:Agent] 📧 Email assistant injected: ${injected.length} tools`);
  };
}

/**
 * makeInjectCalendar(tools, injected, CALENDAR_AGENT_TOOLS)
 * Returns arm executor: injects calendar tool defs into live tools map, logs injection count.
 */
function makeInjectCalendar(tools, injected, CALENDAR_AGENT_TOOLS) {
  return function injectCalendar() {
    for (const [name, def] of Object.entries(CALENDAR_AGENT_TOOLS)) {
      if (!tools[name]) {
        tools[name] = bindRunSignalTool(def);
        injected.push(name);
      }
    }
    logger.debug(`[SDK:Agent] 📅 Calendar assistant injected: ${injected.length} tools`);
  };
}

module.exports = { makeInjectEmail, makeInjectCalendar };
