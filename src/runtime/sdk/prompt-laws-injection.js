"use strict";
/**
 * [PC-AUTOMATION Wave1 P1-3] Automation Prompt Laws — browser discipline rules
 * appended to the system-prompt tail. Targets the failure modes Boss documented
 * 2026-11-07: agents opening endless new tabs, losing track of which account is
 * logged in where, and clicking blind after popups.
 *
 * [PC-AUTOMATION Wave2 P1] LAW TEXT MOVED. This module no longer owns any law
 * strings — it renders from src/runtime/automation-laws.js, the single source
 * of truth shared with desktop-agent.js. Adding a law is a one-file edit now;
 * editing one entry point can no longer silently desync the other.
 *
 * CONTRACTS (unchanged, same family as situation-injection.js):
 *  - static text, zero LLM calls, zero subprocess, zero I/O
 *  - kill switch: env YOY_DISABLE_PROMPT_LAWS=1
 *  - empty string when disabled
 */

const { getBrowserLawLines, renderBlocks, DOMAINS, BLOCKS } = require("../automation-laws");

// Back-compat export: the literal browser-rule text, resolved from the registry.
const LAWS = renderBlocks(["browserLaws"]).join("\n");

function getPromptLawsInjection() {
  try {
    const lines = getBrowserLawLines();
    if (!lines.length) return "";
    return "\n\n[AUTOMATION LAWS]\n" + lines.join("\n") + "\n";
  } catch (_) {
    return "";
  }
}

module.exports = { getPromptLawsInjection, LAWS, DOMAINS, BLOCKS };
