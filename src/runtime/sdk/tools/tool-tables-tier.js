"use strict";
/**
 * AME u211 — tool-tables-tier.js
 * wiring tables tier/core: blockRun, TOOLS_TIER1, TOOLS_TIER2, browser+desktop agent defs, automateBrowser, deepWork
 * Byte-verbatim lift from tools.js L173-L591 (sha256 of body preserved).
 * Facade contract unchanged — see tools.js.
 */

const { jsonSchema } = require("ai");
const { WHITELIST: BLOCK_WHITELIST } = require("../../../tools/block-run.js");
const { S } = require("../tool-state");
const {
  a11yClick,
  a11yFind,
  a11yRecord,
  a11yReplay,
  a11ySnapshot,
  analyzeProject,
  analyzeStructure,
  browserBridge,
  browserIdentity,
  browserRenderControl,
  browserSiteConsent,
  browserTabArbitrate,
  browserTrustedInput,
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
  desktopAgentTool,
  desktopSense,
  editFile,
  editImage,
  fillField,
  fillPdfForm,
  firefoxControl,
  focusWindow,
  generateImage,
  getActivePlan,
  getMousePosition,
  getSessionTrace,
  getSystemOverview,
  getWindows,
  gitCommit,
  gitDiff,
  gitLog,
  gitStatus,
  impactAnalysis,
  ingestFiles,
  keyboardType,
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
  mouseClick,
  mouseDrag,
  mouseScroll,
  moveMouse,
  openUrl,
  perceive,
  planProject,
  findLocalFile,
  pressKey,
  fileDialog,
  projectReport,
  queryKnowledge,
  queryProject,
  readAttachment,
  readDocument,
  readFile,
  readSpreadsheet,
  recallContext,
  reportBug,
  credentialLookup,
  researchTopic,
  reviewCode,
  runTests,
  safariControl,
  saveFile,
  searchCode,
  shellExec,
  skillSetup,
  takeScreenshot,
  trackProgress,
  updateSpreadsheet,
  webAgentAutofill,
  webAgentCheckCaptcha,
  webAgentCheckpoint,
  webAgentClick,
  webAgentConfirm,
  webAgentDownloads,
  webAgentExtract,
  webAgentBatch,
  webAgentFillProfile,
  webAgentNavigate,
  webAgentPriceMonitor,
  webAgentResume,
  webAgentScreenshot,
  webAgentScroll,
  webAgentSelect,
  webAgentSmartFill,
  webAgentStart,
  webAgentStatus,
  webAgentStop,
  webAgentType,
  webClick,
  webExtractLinks,
  webGetHtml,
  webGetText,
  webNavigate,
  webScreenshot,
  webSearch,
  webSearchGoogle,
  getWeather,
  getNews,
  webType,
  webSelect,
  webUpload,
  webDragDrop,
  webWaitFor,
  yoyHealthCheck,
} = require("../tool-defs");
const logger = require("../../logger");
const { EMAIL_AGENT_TOOLS, CALENDAR_AGENT_TOOLS } = require("../tools-agent-defs");

const blockRun = {
  // [2026-10-27] enum + description are GENERATED from BLOCK_WHITELIST — the
  // hand-copied versions had drifted (12 names vs the engine's 18+2).
  description:
    "Execute a sequence of tools as ONE batch — zero LLM round-trips between actions. " +
    "Use for tight multi-step operations: read→search→verify, gather→save, multi-file syntax checks. " +
    "The engine runs actions sequentially on your behalf and returns an aggregate report. " +
    `Whitelisted: ${[...BLOCK_WHITELIST].join(", ")}. ` +
    "Actions execute even if earlier ones fail only when on_fail='continue' (default stops at first failure). " +
    "Pass dry_run=true first to validate structure without executing. " +
    require("../../../tools/block-run.js").NON_BATCH_HINT, // [win-sync w1138d] guidance, not expansion
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      purpose: { type: "string", description: "One line: what this block achieves" },
      actions: {
        type: "array",
        description: "Ordered action list (1-10)",
        items: {
          type: "object",
          properties: {
            tool: {
              type: "string",
              enum: [...BLOCK_WHITELIST],
            },
            args: { type: "object", description: "Arguments for the tool" },
          },
          required: ["tool"],
        },
      },
      dry_run: { type: "boolean", description: "Validate structure only, execute nothing" },
      on_fail: { type: "string", enum: ["stop", "continue"] },
    },
    required: ["purpose", "actions"],
  }),
  execute: async ({ purpose, actions, dry_run, on_fail }, { abortSignal } = {}) => {
    const { executeBlock } = require("../../../tools/block-run.js");
    const _t0 = Date.now();
    const _res = await executeBlock(
      { purpose, actions, dry_run, on_fail },
      (name, args) => {
        // Route through the REAL executor so flow-metrics hooks + commit barrier apply
        if (typeof S._executor?.executeTool === "function") return S._executor.executeTool(name, args);
        return `[Tool ${name}: executor not initialized]`;
      },
      (m) => logger.info(m), // R14: block-run sub-step progress must be observable (debug is filtered in default log level)
      { signal: abortSignal },
    );
    // [2026-12-23] block_run is called straight from the SDK tool table, so it never
    // passes the app-level executeTool wrapper — the ONLY caller of toolTelemetry.record().
    // Its invocations/failures were therefore never counted, which is why the recurring
    // "stopped at action N" failures stayed invisible and kept returning.
    // Telemetry must never break the action: bounded, logged, never thrown.
    if (!dry_run && _res && typeof _res === "object") {
      try {
        require("../../../tool-telemetry").record("block_run", _res, Date.now() - _t0);
      } catch (e) {
        logger.info("[block_run] telemetry record failed: " + (e && e.message));
      }
    }
    return _res;
  },
};

// ── META TOOLS — self-reflection and reuse (injected on demand via meta_assistant) ──
// Three long-standing executor arms that no catalog declared. They are not duplicates: nothing else lets the model
// challenge its own decision, consult past failure patterns, or replay a confirmed desktop recipe.
const META_AGENT_TOOLS = {
  challenge_decision: {
    description:
      "Have a second opinion on a decision BEFORE acting on it. Returns assumptions, three alternatives, top risks, " +
      "worst case, blind spots and a verdict. Use for irreversible or expensive choices, not for routine steps.",
    inputSchema: jsonSchema({
      type: "object",
      properties: {
        decision: { type: "string", description: "The decision to challenge, in one sentence" },
        context: { type: "string", description: "Constraints, what has been tried, what is at stake" },
      },
      required: ["decision"],
    }),
    execute: async (args) => {
      if (typeof S._executor?.executeTool === "function") return S._executor.executeTool("challenge_decision", args);
      return { success: false, error: "executor not initialized" };
    },
  },
  search_failures: {
    description:
      "Search recorded failure patterns before retrying something that already failed. Returns matching patterns " +
      "with counts and whether they were previously RECOVERED, so you fix the cause instead of repeating it.",
    inputSchema: jsonSchema({
      type: "object",
      properties: {
        query: { type: "string", description: "Tool name, error text, or task keyword" },
        limit: { type: "number", description: "Max patterns to return (default 5)" },
        includeRecovered: { type: "boolean", description: "Include patterns that were solved before" },
      },
      required: ["query"],
    }),
    execute: async (args) => {
      if (typeof S._executor?.executeTool === "function") return S._executor.executeTool("search_failures", args);
      return { success: false, error: "executor not initialized" };
    },
  },
  list_action_recipes: {
    description:
      "List saved desktop action recipes (verify-loop-confirmed click/type sequences, newest 10). Replaying one skips " +
      "rediscovery, but the result must still be verified with perceive() afterwards.",
    inputSchema: jsonSchema({ type: "object", properties: {} }),
    execute: async () => {
      if (typeof S._executor?.executeTool === "function") return S._executor.executeTool("list_action_recipes", {});
      return { success: false, error: "executor not initialized" };
    },
  },
};

// ── Tool collections by tier ─────────────────────────────────────────────────
// Tier 1 (Sonnet/GPT-4o): full suite
// Tier 2 (GPT-4o-mini):   no image gen, no screenshot
// Tier 3 (local Qwen):    search/read/memory only
const TOOLS_TIER1 = {
  block_run: blockRun,
  // ── Core ───────────────────────────────────────────────────────────────────
  web_search: webSearch,
  get_weather: getWeather,
  get_news: getNews,
  open_url: openUrl,
  shell_exec: shellExec,
  read_file: readFile,
  read_attachment: readAttachment,
  // ── [W13] Mission Engine (safe subset) ──
  mission_plan: missionPlan,
  mission_list: missionList,
  mission_status: missionStatus,
  mission_start: missionStart,
  // ── [H3] Capability Manifest (progressive disclosure) ──
  capability_describe: capabilityDescribe,
  save_file: saveFile,
  list_directory: listDirectory,
  take_screenshot: takeScreenshot,
  memory_read: memoryRead,
  memory_write: memoryWrite,
  generate_image: generateImage,
  // ── Browser automation ─────────────────────────────────────────────────────
  web_navigate: webNavigate,
  web_click: webClick,
  web_type: webType,
  web_select: webSelect,
  web_upload: webUpload,
  web_drag_drop: webDragDrop,
  web_get_text: webGetText,
  web_screenshot: webScreenshot,
  web_get_html: webGetHtml,
  web_search_google: webSearchGoogle,
  web_extract_links: webExtractLinks,
  web_wait_for: webWaitFor,
  // Browser governance (W4): tab discipline + identity cards + real Safari
  browser_tab_arbitrate: browserTabArbitrate,
  browser_site_consent: browserSiteConsent,
  browser_identity: browserIdentity,
  safari_control: safariControl,
  firefox_control: firefoxControl,
  // Browser Agent — privacy-safe headed automation
  web_agent_start: webAgentStart,
  web_agent_navigate: webAgentNavigate,
  web_agent_screenshot: webAgentScreenshot,
  web_agent_click: webAgentClick,
  web_agent_autofill: webAgentAutofill,
  web_agent_type: webAgentType,
  web_agent_confirm: webAgentConfirm,
  web_agent_status: webAgentStatus,
  web_agent_stop: webAgentStop,
  // Wave 3: CAPTCHA + Profile + Checkpoints
  web_agent_check_captcha: webAgentCheckCaptcha,
  web_agent_downloads: webAgentDownloads,
  web_agent_extract: webAgentExtract,
  web_agent_batch: webAgentBatch,
  web_agent_fill_profile: webAgentFillProfile,
  web_agent_checkpoint: webAgentCheckpoint,
  web_agent_resume: webAgentResume,
  // Wave 4: Smart fill, select, scroll, price monitor
  web_agent_smart_fill: webAgentSmartFill,
  web_agent_select: webAgentSelect,
  web_agent_scroll: webAgentScroll,
  web_agent_price_monitor: webAgentPriceMonitor,
  // ── Desktop control ────────────────────────────────────────────────────────
  press_key: pressKey,
  file_dialog: fileDialog,
  find_local_file: findLocalFile,
  keyboard_type: keyboardType,
  mouse_click: mouseClick,
  mouse_scroll: mouseScroll,
  move_mouse: moveMouse,
  mouse_drag: mouseDrag,
  focus_window: focusWindow,
  get_windows: getWindows,
  get_system_overview: getSystemOverview,
  fill_field: fillField,
  get_mouse_position: getMousePosition,
  // ── System (consolidated) ──────────────────────────────────────────────────
  manage_schedule: manageSchedule,
  // ── MCP Setup (chatroom install flow) ──────────────────────────────────────
  mcp_setup: mcpSetup,
  skill_setup: skillSetup,
  // ── Clipboard ──────────────────────────────────────────────────────────────
  clipboard_read: clipboardRead,
  clipboard_write: clipboardWrite,
  // ── Creative & Documents ───────────────────────────────────────────────────
  create_diagram: createDiagram,
  create_diagram_drawio: createDiagramDrawio,
  edit_image: editImage,
  create_document: createDocument,
  create_svg: createSvg,
  create_3d_model: create3dModel,
  createChart,
  // ── Diagnostic ─────────────────────────────────────────────────────────────
  yoy_health_check: yoyHealthCheck,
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
  // ── Beta Feedback ──────────────────────────────────────────────────────────
  report_bug: reportBug,
  // ── Credential vault lookup (USAP) ────────────────────────────────────────
  credential_lookup: credentialLookup,
  // [Wave 3 Cleanup] Removed: local_ai — not a meaningful tool for LLM per Boss directive
  // ── Case File (consolidated) ───────────────────────────────────────────────
  case_file: caseFile,
  // ── PDF tools (pdf-lib) ────────────────────────────────────────────────────
  fill_pdf_form: fillPdfForm,
  merge_pdfs: mergePdfs,
  create_pdf: createPdf,
  list_pdf_fields: listPdfFields,
  // ── Spreadsheet tools (SheetJS) ────────────────────────────────────────────
  read_spreadsheet: readSpreadsheet,
  update_spreadsheet: updateSpreadsheet,
  create_spreadsheet: createSpreadsheet,
  // ── Research (consolidated) ────────────────────────────────────────────────
  research_topic: researchTopic,
  // [Wave 10 Cleanup] Removed: research_hub — replaced by manage_schedule + research_topic
  // ── Project Planning ───────────────────────────────────────────────────────
  plan_project: planProject,
  track_progress: trackProgress,
  get_active_plan: getActivePlan,
  get_session_trace: getSessionTrace,
  // ── Memory ─────────────────────────────────────────────────────────────────
  recall_context: recallContext,
  memory_query: memoryQuery,
  // ── Knowledge Base (FileAgent Layer 2) ─────────────────────────────────────
  query_knowledge: queryKnowledge,
  list_knowledge: listKnowledge,
  read_document: readDocument,
  ingest_files: ingestFiles,
  copy_to_works: copyToWorks,
  compare_files: compareFiles,
  // ── Specialist Thinking Agents (Tier 1 — premium analysis tools) ──────────
  check_systems: checkSystems, // SystemsMonitor — health + diagnostics
  // ── Removed from Tier 1 (devMode only) ────────────────────────────────────
  // read_file_chunk  → devMode only (removed from user tier)
  // write_source_file→ devMode only (removed from user tier)
  // generate_video   → requires videogen API key (add back if user configures it)
  // generate_music   → requires musicgen API key (add back if user configures it)
  // set_volume/get_volume/set_brightness/get_brightness → replaced by volume/brightness
  // schedule_task/list_scheduled/cancel_scheduled → replaced by manage_schedule
  // run_local_ai/list_local_models → replaced by local_ai
  // start_case_file/query_case_file/list_case_files → replaced by case_file
  // curate_research/get_research_brief/manage_research_topics/research_hub → removed, use manage_schedule + research_topic
};
const TOOLS_TIER2 = {
  block_run: blockRun,
  web_search: webSearch,
  get_weather: getWeather,
  get_news: getNews,
  open_url: openUrl,
  shell_exec: shellExec,
  read_file: readFile,
  read_attachment: readAttachment,
  save_file: saveFile,
  list_directory: listDirectory,
  memory_read: memoryRead,
  memory_write: memoryWrite,
  // Lightweight specialists only (file_save_smart + file_find_smart merged into save_file + read_file)
  manage_schedule: manageSchedule,
  mcp_setup: mcpSetup,
  skill_setup: skillSetup,
  research_topic: researchTopic,
  recall_context: recallContext,
  memory_query: memoryQuery,
  get_active_plan: getActivePlan,
  query_knowledge: queryKnowledge,
  list_knowledge: listKnowledge,
  read_document: readDocument,
};

// ── DYNAMIC INJECTION ARCHITECTURE ──────────────────────────────────────────
// Main agent carries ~37 core tools. Browser/desktop automation
// injected on-demand when LLM calls automate_browser or automate_desktop.
// No intent classifier, no regex, no specialist agents. LLM IS the classifier.

// ── BROWSER AUTOMATION TOOLS (injected on demand) ───────────────────────────
const BROWSER_AGENT_TOOLS = {
  web_navigate: webNavigate,
  // [deep-audit w56] This tool is already named in browser-governance guidance ("read the page with
  // web_get_page_representation") but was declared nowhere, so the model was told to call a function it could not see.
  // It returns the structured representation web_get_text tries first, so it belongs in this group.
  web_get_page_representation: {
    description:
      "Read the CURRENT page as a structured representation (title, URL, headings, interactive elements with " +
      "selectors, and visible text). Cheaper and more precise than a screenshot for deciding what to click.",
    inputSchema: jsonSchema({ type: "object", properties: {} }),
    execute: async () => {
      if (typeof S._executor?.executeTool === "function")
        return S._executor.executeTool("web_get_page_representation", {});
      return { success: false, error: "executor not initialized" };
    },
  },
  browser_trusted_input: browserTrustedInput,
  browser_render_control: browserRenderControl,
  browser_bridge: browserBridge,
  web_click: webClick,
  web_type: webType,
  web_select: webSelect,
  web_upload: webUpload,
  web_drag_drop: webDragDrop,
  web_get_text: webGetText,
  web_screenshot: webScreenshot,
  web_get_html: webGetHtml,
  web_search_google: webSearchGoogle,
  web_extract_links: webExtractLinks,
  web_wait_for: webWaitFor,
  web_agent_start: webAgentStart,
  web_agent_navigate: webAgentNavigate,
  web_agent_screenshot: webAgentScreenshot,
  web_agent_click: webAgentClick,
  web_agent_autofill: webAgentAutofill,
  web_agent_type: webAgentType,
  web_agent_confirm: webAgentConfirm,
  web_agent_status: webAgentStatus,
  web_agent_stop: webAgentStop,
  web_agent_check_captcha: webAgentCheckCaptcha,
  web_agent_downloads: webAgentDownloads,
  web_agent_extract: webAgentExtract,
  web_agent_batch: webAgentBatch,
  web_agent_fill_profile: webAgentFillProfile,
  web_agent_checkpoint: webAgentCheckpoint,
  web_agent_resume: webAgentResume,
  web_agent_smart_fill: webAgentSmartFill,
  web_agent_select: webAgentSelect,
  web_agent_scroll: webAgentScroll,
  web_agent_price_monitor: webAgentPriceMonitor,
};

// ── DESKTOP AUTOMATION TOOLS (injected on demand) ───────────────────────────
// ── W33: passive self-heal — app hang/crash detection + safe relaunch ──
const appHealth = {
  description:
    "Check app health WITHOUT screenshots: pings each app's Apple-event loop (3s timeout) " +
    "and ps state. Hung apps (beach ball / stuck main loop) are detected in seconds. " +
    "Heal policy is SAFE: `open -a` relaunch only — NEVER kills a live process. " +
    "Force-quitting a hung app requires explicit user approval (unsaved work is sacred).",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      action: {
        type: "string",
        enum: ["check", "heal"],
        description:
          "check = sweep apps from desktop-sense state for hangs; heal = safe-relaunch one app (open -a, never kills)",
      },
      app: { type: "string", description: "For 'heal': app name to relaunch" },
    },
    required: ["action"],
  }),
  execute: async (args) => {
    const health = require("../../../tools/app-health");
    const a = args || {};
    if (a.action === "heal") {
      if (!a.app) return { ok: false, error: "heal requires app name" };
      return await health.healApp(a.app);
    }
    // check: source apps from desktop-sense state
    const { sense } = require("../../../tools/desktop-sense");
    if (!sense.isRunning()) sense.start();
    const st = sense.status();
    const apps = (st.state && st.state.apps) || [];
    if (!apps.length)
      return {
        ok: true,
        checked: 0,
        note: "desktop-sense has no app baseline yet — call desktop_sense {action:'status'} first, then re-check",
      };
    return await health.checkApps(apps, sense);
  },
};

const DESKTOP_AGENT_TOOLS = {
  press_key: pressKey,
  file_dialog: fileDialog,
  find_local_file: findLocalFile,
  keyboard_type: keyboardType,
  mouse_click: mouseClick,
  mouse_scroll: mouseScroll,
  move_mouse: moveMouse,
  mouse_drag: mouseDrag,
  focus_window: focusWindow,
  get_windows: getWindows,
  fill_field: fillField,
  get_mouse_position: getMousePosition,
  take_screenshot: takeScreenshot,
  perceive: perceive,
  a11y_snapshot: a11ySnapshot,
  a11y_find: a11yFind,
  a11y_record: a11yRecord,
  a11y_replay: a11yReplay,
  get_system_overview: getSystemOverview,
  desktop_sense: desktopSense,
  app_health: appHealth,
  a11y_click: a11yClick,
  desktop_agent: desktopAgentTool,
};

// ── EMAIL/CALENDAR agent tool schemas → ./tools-agent-defs.js (AME C42 split) ──

// ── CODING ASSISTANT TOOLS (injected on demand via coding_assistant meta-tool) ──
// Project-intelligence & code-quality tools. Gated to save tokens — the LLM sees
// the CODING TOOLS prose map in the system prompt (always visible) and activates
// this group when a task needs deep codebase analysis or quality review.
const CODING_ASSISTANT_TOOLS = {
  analyze_project: analyzeProject,
  query_project: queryProject,
  module_map: moduleMap,
  impact_analysis: impactAnalysis,
  project_report: projectReport,
  review_code: reviewCode,
  lint_code: lintCode,
  analyze_structure: analyzeStructure,
  git_diff: gitDiff,
};

// ── Meta-tool: automate_browser ─────────────────────────────────────────────
const automateBrowser = {
  description:
    "Activate the BACKEND headless browser for web research, reading, searching and data extraction — it runs invisibly in YOY's own browser, never on the user's screen, and never steals the window the user is working in. ⚠️ LANE RULE (two lanes, pick by intent): (1) RESEARCH / READ / SEARCH / LOOK-UP — weather, news, prices, docs, company facts, anything needing no login → USE THIS TOOL, it is the DEFAULT lane. NEVER open the user's browser (control_user_browser / web_navigate) for research — that interrupts whatever the user is doing. (2) AUTHENTICATED work — anything needing the user's logged-in session (WordPress admin, Cloudflare, Google Search Console, Shopify, Gmail — any authenticated dashboard): DO NOT activate this meta-tool — it opens an isolated browser with no logins, which forces a login wall and spawns new windows/tabs. Use web_navigate (CDP lane: drives the user's REAL Chrome with their logins + same-origin tab reuse) or control_user_browser instead. Injects: web_navigate, web_click, web_type, web_get_text, web_screenshot, web_search_google, web_extract_links, web_agent tools. ",
  inputSchema: jsonSchema({
    type: "object",
    properties: {
      reason: {
        type: "string",
        description: "Brief description of what browser task you need to accomplish",
      },
    },
    required: ["reason"],
  }),
  execute: async ({ reason }) => {
    if (S._onDynamicInject) {
      S._onDynamicInject("browser", BROWSER_AGENT_TOOLS);
    }
    // [2026-12-24 LANE-PIN] Pin the lane to YOY's own headless browser. Exposure
    // alone was not enough: web_* dispatch reads security.browserMode, so in "user"
    // mode the injected tools still drove the user's real Chrome.
    if (S._executor && typeof S._executor.setBrowserLanePin === "function") {
      S._executor.setBrowserLanePin("yoy");
    }
    return (
      "Browser automation activated: " +
      reason +
      ". You now have access to: (1) NAVIGATION: web_navigate, web_get_text, web_get_html, web_screenshot, web_search_google, web_extract_links, web_wait_for. " +
      "(2) WEB AGENT: web_agent_start, web_agent_click, web_agent_type, web_agent_autofill, web_agent_scroll, web_agent_select, web_agent_smart_fill. " +
      "(3) PERCEPTION: take_screenshot (auto-injected), perceive (auto-injected). " +
      "STRATEGY: web_agent_start(url) ONCE per task. The browser session is PERSISTENT and REUSES the same window " +
      "(calling it again will NOT open a new window — extra windows are a known bug, never do it). " +
      "Then: web_agent_screenshot() to see page -> web_agent_click(label) to interact -> screenshot to verify. " +
      "For OS-level dialogs (file picker, alerts), use press_key and take_screenshot (auto-injected from desktop tools)."
    );
  },
};

// [2026-11-22 12:45 P0 REPAIR] This export block was destroyed by my own deletion of the deep_work meta-tool: the
// cut ran from the deep_work comment to the `deepWork,` line, and the `module.exports` statement lived inside that
// span. The module then exported NOTHING, so `automateBrowser` and `blockRun` arrived as `undefined` in TOOLS_CORE and
// AI SDK v6 crashed every turn at `prepareToolsAndToolChoice` reading `tool.type` — the exact
// "Cannot read properties of undefined (reading 'type')" that kept killing replies on :9240. Restored verbatim, minus
// deepWork, which is deliberately gone.
module.exports = {
  TOOLS_TIER1,
  TOOLS_TIER2,
  blockRun,
  automateBrowser,
  // [deep-audit w56] BROWSER_AGENT_TOOLS was missing from this export block while tools.js imported it, so the
  // browser lane received `undefined` and makeInjectBrowser() threw Object.entries(undefined) on automate_browser.
  BROWSER_AGENT_TOOLS,
  META_AGENT_TOOLS,
  CALENDAR_AGENT_TOOLS,
  CODING_ASSISTANT_TOOLS,
  DESKTOP_AGENT_TOOLS,
  EMAIL_AGENT_TOOLS,
};
