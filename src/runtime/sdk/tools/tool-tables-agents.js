"use strict";
/**
 * AME u211 — tool-tables-agents.js
 * agent tables: automateDesktop, controlAnyApp, controlUserBrowser, email/calendar/coding, TOOLS_CORE, SAFE_MODE_TOOLS
 * Byte-verbatim lift from tools.js L593-L984 (sha256 of body preserved).
 * Facade contract unchanged — see tools.js.
 */

const { jsonSchema } = require("ai");
const { S } = require("../tool-state");
const {
  analyzeProject,
  analyzeStructure,
  browserIdentity,
  browserSiteConsent,
  browserTabArbitrate,
  capabilityDescribe,
  caseFile,
  checkSyntax,
  checkSystems,
  clipboardRead,
  clipboardWrite,
  compareFiles,
  copyToWorks,
  create3dModel,
  createChart,
  createDiagram,
  createDiagramDrawio,
  createDocument,
  createPdf,
  createSpreadsheet,
  createSvg,
  editFile,
  editImage,
  fillPdfForm,
  generateImage,
  getActivePlan,
  gitCommit,
  gitDiff,
  gitLog,
  gitStatus,
  impactAnalysis,
  ingestFiles,
  lintCode,
  listDirectory,
  listKnowledge,
  listPdfFields,
  manageSchedule,
  mcpSetup,
  memoryQuery,
  memoryRead,
  memoryWrite,
  mergePdfs,
  missionList,
  missionPlan,
  missionStart,
  missionStatus,
  moduleMap,
  openUrl,
  planProject,
  projectReport,
  queryKnowledge,
  queryProject,
  readDocument,
  readFile,
  readSpreadsheet,
  recallContext,
  recallOriginal,
  reportBug,
  credentialLookup,
  researchTopic,
  reviewCode,
  runTests,
  saveFile,
  searchCode,
  shellExec,
  skillSetup,
  trackProgress,
  updateSpreadsheet,
  webExtractLinks,
  webGetHtml,
  webGetText,
  webSearch,
  webSearchGoogle,
  webWaitFor,
  yoyHealthCheck,
} = require("../tool-defs");
const {
  CALENDAR_AGENT_TOOLS,
  CODING_ASSISTANT_TOOLS,
  DESKTOP_AGENT_TOOLS,
  EMAIL_AGENT_TOOLS,
  META_AGENT_TOOLS, // [deep-audit w56] meta_assistant injects this group
  automateBrowser,
  blockRun,
} = require("./tool-tables-tier");

// ── Meta-tool: automate_desktop ─────────────────────────────────────────────
const automateDesktop = {
  description:
    "Activate desktop automation for native app tasks — controlling windows, clicking UI elements, typing, managing apps. Uses A11y accessibility tree (PRIMARY, 5x faster) with nut.js pixel control (FALLBACK for games/canvas). Injects: perceive, a11y_snapshot/find/click, mouse_click/scroll/drag, press_key, keyboard_type, take_screenshot, desktop_agent. ",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      reason: {
        type: "string",
        description: "Brief description of what desktop task you need to accomplish",
      },
    },
    required: ["reason"],
  }),
  execute: async ({ reason }) => {
    if (S._onDynamicInject) {
      S._onDynamicInject("desktop", DESKTOP_AGENT_TOOLS);
    }
    return (
      "Desktop automation activated: " +
      reason +
      ". You now have access to: (1) PERCEPTION: perceive, a11y_snapshot, a11y_find, a11y_click, take_screenshot — " +
      "ALWAYS call perceive() first to see the screen. (1b) WORLD VIEW: get_system_overview — ONE call fuses desktop windows + browser tabs + frontmost a11y digest. " +
      "(2) ACTION: mouse_click, mouse_scroll, move_mouse, mouse_drag, " +
      "press_key, keyboard_type, fill_field, focus_window, get_windows, get_mouse_position. " +
      "(3) AUTONOMOUS: desktop_agent for multi-step tasks. " +
      "STRATEGY: perceive() → a11y_find(description) → a11y_click(elementId) → perceive() to verify. " +
      "For app-specific tasks, also activate control_any_app to get structured app control via use_app."
    );
  },
};

// control_any_app internals — single owners (row L180: CC35 execute -> thin sequencer)
// AppControlEngine.init() runs in setImmediate, so the registry may be empty at
// first — the wait-loop below handles it.
async function _ensureUseAppInjected() {
  try {
    const { dynamicRegistry } = require("../dynamic-registry");

    // Wait up to 10s for AppControlEngine init to complete
    let attempts = 0;
    while ((!dynamicRegistry || dynamicRegistry.size() === 0) && attempts < 20) {
      await new Promise((r) => setTimeout(r, 500));
      attempts++;
    }

    if (dynamicRegistry && dynamicRegistry.size() > 0) {
      for (const schema of dynamicRegistry.getSchemas()) {
        if (schema.function.name === "use_app") {
          S._onDynamicInject("app", { use_app: { app_control: true } });
        }
      }
    } else {
      // Registry still empty — trigger init directly as fallback
      try {
        const { AppControlEngine } = require("../../../app-control/index");
        const appControl = new AppControlEngine({ config: {} });
        await appControl.init(dynamicRegistry);
        if (dynamicRegistry.size() > 0) {
          S._onDynamicInject("app", { use_app: { app_control: true } });
        }
      } catch (e2) {
        return (
          "App control initialization failed: " +
          (e2.message || "unknown error") +
          ". Please ask the user to restart YOY."
        );
      }
    }
  } catch (_) {
    if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
  }
}

// D.1: Auto-inject perceive + a11y + screenshot so LLM can "see" the app
const APP_PERCEPTION_TOOLS = ["perceive", "a11y_snapshot", "a11y_find", "a11y_click", "take_screenshot"];

function _injectPerceptionTools() {
  for (const tName of APP_PERCEPTION_TOOLS) {
    if (DESKTOP_AGENT_TOOLS[tName]) {
      S._onDynamicInject("desktop_perception", { [tName]: DESKTOP_AGENT_TOOLS[tName] });
    }
  }
}

// ── Meta-tool: control_any_app ────────────────────────────────────────────
// Lazy-loads the AppControl use_app tool when the LLM needs to control apps.
// Only visible when appControl permission is granted but use_app is not yet loaded.
const controlAnyApp = {
  description:
    "Activate app control capabilities. Call this when you need to interact with installed desktop applications " +
    "like VS Code, Figma, Slack, Zoom, Blender, or any other app on the user's machine. " +
    "This injects the use_app tool into your session, which lets you discover, control, and automate any installed app via CLI.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      reason: {
        type: "string",
        description: "Brief description of what app you need to control and what you want to do",
      },
    },
    required: ["reason"],
  }),
  execute: async ({ reason }) => {
    if (S._onDynamicInject) {
      await _ensureUseAppInjected(); // use_app via dynamic registry (waits out AppControlEngine init)
      _injectPerceptionTools(); // D.1: perceive + a11y + screenshot
    }
    return (
      "App control activated: " +
      reason +
      ". You now have access to the use_app tool, PLUS perceive/a11y tools to see the screen. " +
      "IMPORTANT: Always call perceive() first to understand the app's UI, then use use_app for structured actions, " +
      'or a11y_click for precise UI interaction. Call use_app with { app: "list" } to see all available apps.'
    );
  },
};

// ── Meta-tool: control_user_browser ────────────────────────────────────────
// Option 2 browser control — uses App Control CLI to drive user's real Chrome/Safari/Edge.
// Only available when browserControl=ON, browserMode="user", and desktopAutomation + softwareControlApps are ON.
const controlUserBrowser = {
  description:
    "Control the user's real browser (Chrome/Safari/Edge) via App Control. " +
    "Use this when you need to access the user's logged-in sessions — Gmail, Google Docs, social media, etc. " +
    "This drives the user's actual browser via CLI, so you can see active tabs and use existing sessions. " +
    "Requires Desktop Automation and Software Control to be enabled.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      reason: {
        type: "string",
        description: "Brief description of what you need to do in the user's browser",
      },
    },
    required: ["reason"],
  }),
  execute: async ({ reason }) => {
    // [2026-12-24 LANE-PIN] symmetric with automate_browser: declare the user lane.
    if (S._executor && typeof S._executor.setBrowserLanePin === "function") {
      S._executor.setBrowserLanePin("user");
    }
    // Use App Control to launch/drive the user's browser
    try {
      const { dynamicRegistry } = require("../dynamic-registry");
      const appControl = dynamicRegistry && dynamicRegistry.get("browser_control");
      if (appControl && S._onDynamicInject) {
        S._onDynamicInject("user_browser", { control_user_browser: appControl });
      }
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }
    return (
      "User browser control activated: " +
      reason +
      ". You now have access to the user's real browser via App Control. " +
      "Use web_navigate, web_click, web_type etc. to interact with their active browser session."
    );
  },
};

// ── Meta-tool: email_assistant ──────────────────────────────────────────────
// Lazy-loads email tools when the LLM needs to read/draft/send emails.
// Chatroom-first: LLM reads emails, drafts in chat, asks user to confirm before sending.
const emailAssistant = {
  description: "Activate email tools — read, search, draft, send. Draft in chat first, user confirms before send.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      reason: {
        type: "string",
        description: "Brief description of what email task you need to accomplish",
      },
    },
    required: ["reason"],
  }),
  execute: async ({ reason }) => {
    if (S._onDynamicInject) {
      S._onDynamicInject("email", EMAIL_AGENT_TOOLS);
    }
    return (
      "Email assistant activated: " +
      reason +
      ". You now have access to email tools: email_get_summary, email_read, email_search, email_followup_list, email_followup_done, email_cleanup_scan, email_vip_manage, " +
      "email_classify, email_extract_actions, email_contact_insights, email_draft_reply, " +
      "email_draft_new, email_refine_draft, email_send, email_list_recent, email_get_thread. " +
      "Remember: always draft in chat and get user confirmation before calling email_send."
    );
  },
};

// ── Meta-tool: meta_assistant ───────────────────────────────────────────────
// Lazy-loads the self-reflection group. These three tools were implemented for months but declared nowhere, so the
// model could never call them; they are not duplicates of anything else in the catalog.
const metaAssistant = {
  description:
    "Activate meta tools: challenge_decision (second opinion on an irreversible choice), search_failures (check " +
    "past failure patterns before retrying), list_action_recipes (reuse a verified desktop sequence).",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      reason: {
        type: "string",
        description: "Brief description of what you need to reflect on or reuse",
      },
    },
    required: ["reason"],
  }),
  execute: async ({ reason }) => {
    if (S._onDynamicInject) S._onDynamicInject("meta", META_AGENT_TOOLS);
    return (
      "Meta tools activated: " +
      reason +
      ". Available: challenge_decision (assumptions, alternatives, risks, worst case, blind spots, verdict), " +
      "search_failures (past failure patterns + whether they were recovered), " +
      "list_action_recipes (saved desktop sequences, newest 10 — verify with perceive() after replaying)."
    );
  },
};

// ── Meta-tool: calendar_assistant ───────────────────────────────────────────
// Lazy-loads calendar tools when the LLM needs to check schedules or create events.
const calendarAssistant = {
  description: "Activate calendar tools — check schedule, find slots, prepare meetings, create events.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      reason: {
        type: "string",
        description: "Brief description of what calendar task you need to accomplish",
      },
    },
    required: ["reason"],
  }),
  execute: async ({ reason }) => {
    if (S._onDynamicInject) {
      S._onDynamicInject("calendar", CALENDAR_AGENT_TOOLS);
    }
    return (
      "Calendar assistant activated: " +
      reason +
      ". You now have access to calendar tools: calendar_today, calendar_upcoming, " +
      "calendar_meeting_prep, calendar_find_free_slots, calendar_check_conflicts, " +
      "calendar_create_event, calendar_update_event, calendar_delete_event. " +
      "Remember: always confirm event details with user before creating, updating, or deleting."
    );
  },
};

// ── Meta-tool: coding_assistant ─────────────────────────────────────────────
// Lazy-loads project-intelligence + code-quality tools when the LLM needs deep
// codebase analysis, reviews, linting, or project reports.
const codingAssistant = {
  description:
    "Activate coding assistant tools — deep codebase analysis, code review, linting, project reports. Injects: analyze_project, query_project, module_map, impact_analysis, project_report, review_code, lint_code, analyze_structure, git_diff. Use for large/multi-file code tasks.",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      reason: {
        type: "string",
        description: "Brief description of what coding task you need to accomplish",
      },
    },
    required: ["reason"],
  }),
  execute: async ({ reason }) => {
    if (S._onDynamicInject) {
      S._onDynamicInject("coding", CODING_ASSISTANT_TOOLS);
    }
    return (
      "Coding assistant activated: " +
      reason +
      ". You now have access to: (1) PROJECT INTELLIGENCE: analyze_project (scan structure, projectId), query_project (ask about analyzed code), module_map (grouped modules + deps), impact_analysis (what breaks if file changes), project_report (architecture/audit reports). " +
      "(2) CODE QUALITY: review_code (AI bug/security/perf review), lint_code (ESLint v10 + security rules), analyze_structure (AST analysis). " +
      "(3) GIT: git_diff (see exact line changes). " +
      "STRATEGY: analyze_project first for unfamiliar codebases → query_project for questions → review_code/lint_code before shipping."
    );
  },
};

// ── CORE TOOLS — Always loaded (~37 tools) ──────────────────────────────────
// No browser automation. No desktop control. No voice. No local_ai.
// Those are injected on-demand via automate_browser / automate_desktop.

const TOOLS_CORE = {
  block_run: blockRun,
  // ── [W4/W5 2026-10-23] Browser governance — read-only consults always-on;
  // safari/firefox real-browser drivers are gated by browserControl below.
  browser_tab_arbitrate: browserTabArbitrate,
  browser_site_consent: browserSiteConsent,
  browser_identity: browserIdentity,
  // ── [W16] Mission Engine (safe subset — dispatched via CORE, not TIER1) ──
  mission_plan: missionPlan,
  mission_list: missionList,
  mission_status: missionStatus,
  mission_start: missionStart,
  // ── [H3] Capability Manifest (progressive disclosure) ──
  capability_describe: capabilityDescribe,
  // Web & Research (basic search only)
  web_search: webSearch,
  open_url: openUrl,
  // File Operations
  read_file: readFile,
  save_file: saveFile,
  list_directory: listDirectory,
  // Shell
  shell_exec: shellExec,
  // Memory & Knowledge
  memory_read: memoryRead,
  memory_write: memoryWrite,
  recall_context: recallContext,
  recall_original: recallOriginal,
  memory_query: memoryQuery,
  query_knowledge: queryKnowledge,
  list_knowledge: listKnowledge,
  read_document: readDocument,
  case_file: caseFile,
  // Documentation
  create_document: createDocument,
  create_spreadsheet: createSpreadsheet,
  read_spreadsheet: readSpreadsheet,
  update_spreadsheet: updateSpreadsheet,
  create_pdf: createPdf,
  createChart,
  // Creative
  generate_image: generateImage,
  edit_image: editImage,
  create_diagram: createDiagram,
  create_diagram_drawio: createDiagramDrawio,
  create_svg: createSvg,
  // Research & Planning
  research_topic: researchTopic,
  // [Wave 10] Removed: research_hub
  plan_project: planProject,
  track_progress: trackProgress,
  get_active_plan: getActivePlan,
  check_systems: checkSystems,
  search_code: searchCode,
  check_syntax: checkSyntax,
  edit_file: editFile,
  run_tests: runTests,
  git_status: gitStatus,
  git_commit: gitCommit,
  git_log: gitLog,
  // System
  manage_schedule: manageSchedule,
  mcp_setup: mcpSetup,
  skill_setup: skillSetup,
  report_bug: reportBug,
  credential_lookup: credentialLookup,
  clipboard_read: clipboardRead,
  clipboard_write: clipboardWrite,
  // Meta-tools (inject browser/desktop/app/email/calendar on demand)
  automate_browser: automateBrowser,
  automate_desktop: automateDesktop,
  control_any_app: controlAnyApp,
  control_user_browser: controlUserBrowser,
  email_assistant: emailAssistant,
  calendar_assistant: calendarAssistant,
  meta_assistant: metaAssistant,
  coding_assistant: codingAssistant,
};
// ── SAFE MODE TOOLS — available even when PC is locked ───────────────────────
// Safe Mode blocks PC access (shell, mouse, keyboard, screenshot, user browser).
// YOY's OWN tools remain fully functional — search, diagrams, documents, voice,
// memory, research, file I/O inside YOY workspace only.
const SAFE_MODE_TOOLS = {
  // Web (YOY's own browser/search — NOT user's browser)
  web_search: webSearch,
  open_url: openUrl,
  web_search_google: webSearchGoogle,
  web_get_text: webGetText,
  web_get_html: webGetHtml,
  web_extract_links: webExtractLinks,
  web_wait_for: webWaitFor,
  // YOY internal file system (read/write/list within YOY workspace only)
  read_file: readFile,
  save_file: saveFile,
  list_directory: listDirectory,
  // Memory & knowledge
  memory_read: memoryRead,
  memory_write: memoryWrite,
  recall_context: recallContext,
  recall_original: recallOriginal,
  memory_query: memoryQuery,
  query_knowledge: queryKnowledge,
  list_knowledge: listKnowledge,
  read_document: readDocument,
  ingest_files: ingestFiles,
  copy_to_works: copyToWorks,
  compare_files: compareFiles,
  case_file: caseFile,
  // Creative & document production
  create_diagram: createDiagram,
  create_diagram_drawio: createDiagramDrawio,
  edit_image: editImage,
  create_document: createDocument,
  create_svg: createSvg,
  create_3d_model: create3dModel,
  generate_image: generateImage,
  analyze_project: analyzeProject,
  query_project: queryProject,
  impact_analysis: impactAnalysis,
  search_code: searchCode,
  check_syntax: checkSyntax,
  edit_file: editFile,
  run_tests: runTests,
  review_code: reviewCode,
  analyze_structure: analyzeStructure,
  lint_code: lintCode,
  git_status: gitStatus,
  git_diff: gitDiff,
  git_commit: gitCommit,
  git_log: gitLog,
  module_map: moduleMap,
  project_report: projectReport,
  // PDF & Spreadsheet tools
  fill_pdf_form: fillPdfForm,
  merge_pdfs: mergePdfs,
  create_pdf: createPdf,
  list_pdf_fields: listPdfFields,
  read_spreadsheet: readSpreadsheet,
  update_spreadsheet: updateSpreadsheet,
  create_spreadsheet: createSpreadsheet,
  // Research & planning
  research_topic: researchTopic,
  // [Wave 10] Removed: research_hub
  manage_schedule: manageSchedule,
  plan_project: planProject,
  track_progress: trackProgress,
  get_active_plan: getActivePlan,
  // System diagnostics
  yoy_health_check: yoyHealthCheck,
  // [Wave 3 Cleanup] Removed: local_ai
  // Specialist thinking
  check_systems: checkSystems,
};

module.exports = {
  SAFE_MODE_TOOLS,
  TOOLS_CORE,
  automateDesktop,
  calendarAssistant,
  codingAssistant,
  controlAnyApp,
  controlUserBrowser,
  emailAssistant,
  metaAssistant,
};
