/**
 * web-browser-agent.js — YOY Browser Agent (composition root).
 *
 * [AME C80] three-way split created this file from web-browser.js.
 * [AME C82] phase-2 split: 62.7KB/1,627L monolith →
 *   web-browser-agent-session.js — agent lifecycle, CDP adoption, reaper,
 *                                  selector heal, checkpoint IO + S state accessor
 *   web-browser-agent-tools.js   — AGENT_TOOLS (17 web_agent_* methods)
 * Public API unchanged: { AGENT_TOOLS, setBrowserAgentCallbacks, startOrphanReaper, getPage }.
 * S accessor exported additively for future parts needing live shared state.
 */
const session = require("./web-browser-agent-session");
const { AGENT_TOOLS } = require("./web-browser-agent-tools");

module.exports = {
  AGENT_TOOLS,
  setBrowserAgentCallbacks: session.setBrowserAgentCallbacks,
  startOrphanReaper: session.startOrphanReaper,
  getPage: session.getPage,
  S: session.S,
};
