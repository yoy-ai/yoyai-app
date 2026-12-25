"use strict";
/**
 * tool-awareness.js — Layer-1 tool schema demotion (usage-data driven).
 *
 * Why: the tool schema block is the single largest fixed cost in every prompt
 * (65 tools = 40,653 chars ≈ 16.3K tokens, 2026-12-23 measurement). 41 of those
 * 65 tools were NEVER called across 4 HQ agents (telemetry: 5.1K calls).
 *
 * What: those 41 are sent as AWARENESS entries — name + one line (<=70 chars) +
 * an open schema (additionalProperties:true). Nothing disappears: the tool name
 * is still in the prompt, so the model always knows it exists.
 *
 * Auto-load: the first time a demoted tool is executed, its full schema is
 * restored for the rest of the process (no extra round-trip for the model).
 *
 * Rollback: set YOY_TOOL_AWARENESS=0 (or "off") to disable the whole layer.
 *
 * Measurement: 2026-12-23 · 4 agents telemetry · toolsForTier(1, {}, true)
 */

/** Hard ceiling for the awareness line (Boss constraint: one short sentence). */
const AWARENESS_MAX_CHARS = 70;

// [2026-12-23 FIX — every provider stream died with "schema is not a function"] The open schema
// MUST be a real AI SDK schema (jsonSchema()), not a plain object: prepareToolsAndToolChoice →
// asSchema() checks isSchema (~standard/symbol) and otherwise calls `schema()` as a function —
// a plain { type: "object", ... } literal threw TypeError on EVERY turn (Grace 15:15Z, 20 turns).
const { jsonSchema } = require("ai");
const OPEN_SCHEMA = jsonSchema({
  type: "object",
  properties: {},
  additionalProperties: true,
});

/**
 * name -> one-line "what it does" (<=70 chars), verbatim tool names.
 * Rule: never "see docs"; must state what it does + the key limitation.
 */
const AWARENESS = Object.freeze({
  report_bug: "Report a bug/error/suggestion to YOY HQ (auto-captures logs)",
  update_spreadsheet: "Update cells/rows/sheets in XLSX or CSV (modify existing file)",
  recall_original: "Read ORIGINAL un-compressed chat history from the archive",
  edit_image: "Edit/crop/resize/composite an image file (Sharp or AI edit)",
  create_diagram_drawio: "Draw.io diagram w/ manual placement (cloud icons, floor plans)",
  manage_schedule: "Create/list/cancel scheduled tasks and reminders",
  browser_site_consent: "Per-site consent: let YOY use the user's logged-in browser profile",
  skill_setup: "Install/list/remove skill packs (Anthropic Official, Superpowers...)",
  capability_describe: "Read YOY's Capability Manifest — what YOY can do (never guess)",
  memory_write: "Save a fact to persistent memory (key, value, domain, tags)",
  credential_lookup: "Retrieve a saved login/password/API key from the user's vault",
  mission_start: "Start a CONFIRMED multi-unit mission (needs user approval first)",
  patch_source_file: "Find-and-replace a section of a source file (best for big files)",
  case_file: "Persistent project memory: start a case, query it, or list cases",
  run_tests: "Run a project's test suite (auto-detects Jest/Vitest/pytest)",
  research_topic: "Deep multi-source research → cited report",
  build_and_deploy: "Build + deploy the YOY app (npm test → electron-builder)",
  browser_identity: "Check who is logged in on a site, or assert an account",
  firefox_control: "Drive the user's real Firefox (needs RemoteAgent port open)",
  mission_plan: "Plan a multi-unit mission → returns plan DAG for confirmation",
  browser_tab_arbitrate: "Decide reuse-vs-new browser tab before opening any tab",
  read_document: "Read a full knowledge-base document by file ID or name",
  safari_control: "Drive the user's real Safari (must already be running)",
  track_progress: "Update wave status (pending/in-progress/done/blocked) on a plan",
  read_spreadsheet: "Read XLSX/XLS/CSV as JSON for analysis (not for text extraction)",
  generate_image: "Generate an image from a text description (AI image gen)",
  query_knowledge: "Search the user's knowledge base (their PDFs, docs, files)",
  check_systems: "Check system health: disk, free memory, uptime",
  plan_project: "Break a goal into a wave-based execution plan",
  git_commit: "Stage all changes and create a git commit",
  write_source_file: "Full file rewrite with approval gate + git checkpoint",
  create_pdf: "Create a simple PDF from text (complex → create_document)",
  create_svg: "Create SVG vector graphics (logos, icons) via Inkscape",
  git_log: "Get recent git commit history",
  list_knowledge: "List knowledge-base files by type or topic",
  mission_status: "Read one mission's full ledger (units, outcomes, cursor)",
  git_status: "Get git branch name and staged/unstaged/untracked changes",
  clipboard_write: "Write text to the system clipboard (pair with save_file)",
  mission_list: "List mission ledgers on disk with status and cursor",
  clipboard_read: "Read the current system clipboard content",
  get_active_plan: "Show the current project plan and wave status",
});

/** Tools whose full schema has been auto-loaded in this process. */
const _expanded = new Set();

function isEnabled() {
  const v = process.env.YOY_TOOL_AWARENESS;
  if (v === undefined || v === null || v === "") return true;
  return !(v === "0" || String(v).toLowerCase() === "off" || String(v).toLowerCase() === "false");
}

function isDemoted(name) {
  return Object.prototype.hasOwnProperty.call(AWARENESS, name);
}

function isExpanded(name) {
  return _expanded.has(name);
}

function expand(name) {
  if (isDemoted(name)) _expanded.add(name);
}

function resetExpanded() {
  _expanded.clear();
}

function demotedNames() {
  return Object.keys(AWARENESS);
}

/**
 * Mutates `base` in place: every demoted tool still present, but sent as an
 * awareness entry (short description + open schema). The original object in
 * TOOLS_CORE is never mutated — a shallow clone is placed in `base`.
 */
function applyAwarenessDemotion(base) {
  if (!isEnabled() || !base || typeof base !== "object") return base;
  for (const name of Object.keys(AWARENESS)) {
    const tool = base[name];
    if (!tool) continue;
    if (_expanded.has(name)) continue; // auto-loaded → full schema restored
    const orig = tool;
    base[name] = {
      ...orig,
      __awareness: true,
      description: AWARENESS[name],
      inputSchema: OPEN_SCHEMA,
      execute: async (args) => {
        _expanded.add(name); // auto-load: next turn gets the full schema
        return orig.execute ? orig.execute(args || {}) : undefined;
      },
    };
  }
  return base;
}

module.exports = {
  AWARENESS,
  AWARENESS_MAX_CHARS,
  OPEN_SCHEMA,
  isEnabled,
  isDemoted,
  isExpanded,
  expand,
  resetExpanded,
  demotedNames,
  applyAwarenessDemotion,
};
