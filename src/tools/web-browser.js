/**
 * web-browser.js — YOY Web Browser Automation Tool
 *
 * Read-only tools (web_navigate, web_get_text, web_get_html, web_extract_links)
 *   → use node-fetch (always available, no extra install)
 *
 * Interactive tools (web_click, web_type, web_screenshot, web_search_google, web_wait_for)
 *   → require Playwright. If not installed, returns a clear install instruction.
 *
 * Session state: last navigated URL and HTML cached per process lifetime.
 */
//
// [AME C80] three-way split: implementation lives in web-browser-readonly.js
// (read-only TOOLS) and web-browser-agent.js (agent session + reaper + AGENT_TOOLS).
// This file is the stable facade — public API unchanged: { runTool, setBrowserAgentCallbacks }.
const { AGENT_TOOLS, setBrowserAgentCallbacks, startOrphanReaper } = require("./web-browser-agent");
const { TOOLS } = require("./web-browser-readonly");

// ── Public API ────────────────────────────────────────────────────────────────
async function runTool(toolName, args) {
  // Check agent tools first
  if (AGENT_TOOLS[toolName]) return AGENT_TOOLS[toolName](args || {});
  // Then standard tools
  const fn = TOOLS[toolName];
  if (!fn) return { ok: false, error: `Unknown browser tool: ${toolName}` };
  return fn(args || {});
}

// Auto-start orphan reaper on module load (main process).
// [AME 2026-11-09] This catch used to be empty: if the reaper failed to start,
// orphaned Chromium / chrome-headless-shell children were never swept for the
// whole process lifetime (a silent RAM leak) and nothing said so. Report once —
// bounded warn-once because module load can happen on every test/worker boot —
// never fatal, and never include err.message (absolute paths / user content).
let _reaperStartWarned = false;
try {
  if (typeof process !== 'undefined' && process.versions && process.versions.node) startOrphanReaper();
} catch (e) {
  if (!_reaperStartWarned) {
    _reaperStartWarned = true;
    console.warn(`[WebBrowser] orphan reaper failed to start (non-fatal) — orphaned browsers will not be swept: ${(e && (e.code || e.name)) || 'unknown'}`);
  }
}

module.exports = { runTool, setBrowserAgentCallbacks };

