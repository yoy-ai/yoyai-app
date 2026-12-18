/**
 * [AME Cycle 237] extracted VERBATIM from agent.js L1746-1774 — Cross-Activation Helper
 * (A+C Fix, Boss directive May 2026). Browser tasks auto-inject critical desktop tools
 * so the LLM is not "blind" to OS-level dialogs/notifications/desktop elements.
 */
"use strict";

const logger = require("../logger");
const { bindRunSignalTool } = require("./run-signal"); // [P3-180] injected tools carry the calling run's abortSignal

const DESKTOP_CROSS_OVERLAP = [
  "take_screenshot",
  "press_key",
  "get_windows",
  "focus_window",
  "perceive",
  "a11y_snapshot",
  "a11y_find",
  "a11y_click",
];

function makeInjectDesktopCrossover(tools, injected, DESKTOP_AGENT_TOOLS) {
  return () => {
    let count = 0;
    for (const name of DESKTOP_CROSS_OVERLAP) {
      if (!tools[name] && DESKTOP_AGENT_TOOLS[name]) {
        tools[name] = bindRunSignalTool(DESKTOP_AGENT_TOOLS[name]);
        injected.push(name);
        count++;
      }
    }
    if (count > 0) {
      logger.debug(
        `[SDK:Agent] 🔗 Desktop crossover injected: ${count} tools (take_screenshot, press_key, get_windows, focus_window)`,
      );
    }
  };
}

module.exports = { DESKTOP_CROSS_OVERLAP, makeInjectDesktopCrossover };
