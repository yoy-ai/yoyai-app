/**
 * YOY Tool Executor v2.0 — nut.js Powered
 *
 * ALL PC tool execution goes through here.
 * Every tool is gated by checkSecurity() — if locked, the tool CANNOT execute.
 * Returns structured results back to AI so it can report accurately.
 *
 * v2.0: Replaced PowerShell mouse/keyboard/screenshot with native nut.js
 *       (N-API based — 10x faster, more reliable)
 */

const path = require("path");
const logger = require("./runtime/logger");
const { expandTildeArgs } = require("./runtime/path-args"); // [P3-9] `~` expansion at the dispatch boundary // MUST be early — used throughout module scope
const { normalizeSourceToolArgs, normalizeFileWriteArgs } = require("./runtime/path-args"); // [P3-27/28] sibling path-key aliases

// [PERCEPTION-GOVERNOR 2026-11-09] Every action that can change what is on screen
// invalidates the shared perception cache. Wired at the ONE dispatch choke point
// (_executeToolCore) so no lane — desktop, CDP, browser-agent, a11y — can forget.
const perceptionGovernor = require("./tools/perception-governor");
// [2026-11-23 00:05 Charles, ported from window-sandbox 780dad57a] One mouse, one keyboard, one focused window:
// physical desktop tool calls are serialised across parallel topic runs, so two topics cannot fight for the cursor.
// File IO is deliberately NOT in this set - it stays concurrent and is governed per-file by the write lease.
const desktopLease = require("./tools/desktop-lease");
const DESKTOP_SINGLE_OWNER_TOOLS = new Set([
  "take_screenshot",
  "keyboard_type",
  "type_text",
  "move_mouse",
  "mouse_click",
  "mouse_scroll",
  "mouse_drag",
  "press_key",
  "file_dialog",
  "find_local_file",
  "focus_window",
  "get_windows",
  "clipboard_read",
  "clipboard_write",
  "a11y_snapshot",
  "a11y_find",
  "a11y_record",
  "a11y_replay",
  "a11y_click",
  "perceive",
  "desktop_agent",
  "desktop_verify",
  "fill_field",
  "get_mouse_position",
]);
const STATE_CHANGING_TOOLS = new Set([
  "mouse_click",
  "mouse_scroll",
  "move_mouse",
  "mouse_drag",
  "keyboard_type",
  "type_text",
  "press_key",
  "file_dialog",
  "find_local_file",
  "fill_field",
  "a11y_click",
  "web_click",
  "web_type",
  "web_navigate",
  "web_agent_click",
  "web_agent_type",
  "web_agent_navigate",
  "web_agent_select",
  "web_agent_scroll",
  "web_agent_smart_fill",
  "browser_trusted_input",
  "browser_render_control",
  "use_app",
  "desktop_agent",
  "scroll",
]);
// qa/telemetry is excluded from production builds — graceful fallback to null stub
let createTelemetryLogger;
try {
  createTelemetryLogger = require("./qa/telemetry").createTelemetryLogger;
} catch {
  // intentional: qa/telemetry is excluded from production builds — expected optional module, null-stub is the designed fallback
  createTelemetryLogger = () => null;
}

// Unicode-safe filename helper — keep letters/digits of ALL languages (CJK,
// Cyrillic, emoji…), strip only truly illegal filename chars. Replaces the
// old ASCII-only slug that turned Chinese titles into "_______" garbage.
function _safeIntentName(intent) {
  return (
    String(intent || "file")
      .replace(/[/\\:]/g, "") // path separators + Windows drive colon
      .replace(/[<>"|?*\u0000-\u001f]/g, "") // Windows-reserved + control
      .replace(/[ \t]+/g, " ") // collapse whitespace runs
      .replace(/\s*[-–—]\s*/g, " - ") // normalise dashes with spaces
      .trim()
      .slice(0, 80)
      .replace(/[. ]+$/, "") || "file"
  );
}

// [AME u650] Research Tier Resolver moved byte-verbatim to ./tool-executor-research-tier
// (host was 805L > 800 standard). Same bindings, re-exported unchanged below.
const { _inferResearchTier, _resolveResearchTier } = require("./tool-executor-research-tier");

// Research Orchestrator — multi-agent deep research pipeline
let ResearchOrchestrator;
let generateTextWithFallback;
let setCompatThinkingDepth;
try {
  const _prov = require("./runtime/sdk/providers");
  generateTextWithFallback = _prov.generateTextWithFallback;
  setCompatThinkingDepth = _prov.setCompatThinkingDepth;
} catch (e) {
  // intentional: optional SDK providers — null fallback is the designed degradation path
  generateTextWithFallback = null;
  setCompatThinkingDepth = null;
}
let selectModel;
try {
  selectModel =
    require("./runtime/sdk/providers").selectInternalModel || require("./runtime/sdk/providers").selectModel;
} catch (e) {
  // intentional: optional model selector — null fallback is the designed degradation path
  selectModel = null;
}
try {
  ResearchOrchestrator = require("./runtime/research-orchestrator").ResearchOrchestrator;
} catch {
  // intentional: optional research orchestrator — null fallback is the designed degradation path
  ResearchOrchestrator = null;
}
// Generative service for Tool Output Summariser

// Desktop Safety Manager — ESC override, mouse fight detection, speed limiter
let DesktopSafetyManager;
try {
  // [2026-12-02 01:30 Charles, ported from Alex's window branch alex/fix-launch-wiring-batch]
  // src/tools/desktop-safety.js exports { DesktopSafetyManager }, so requiring the MODULE and calling
  // `new` on it threw "DesktopSafetyManager is not a constructor" — caught by initSubsystem as a
  // degraded subsystem, which made the guard silently absent for every session: no ESC kill switch,
  // no mouse-fight detection, no speed limiter. A shape mismatch between exporter and importer is
  // invisible precisely because the failure path is "degrade quietly".
  DesktopSafetyManager = require("./tools/desktop-safety").DesktopSafetyManager;
} catch (_e) {
  DesktopSafetyManager = null; // non-fatal — safety manager unavailable
}

const capabilityProbe = require("./capability-probe");
// Action Verifier — pre/post action screenshot comparison for verify loop
let ActionVerifier;
try {
  ActionVerifier = require("./tools/action-verifier").ActionVerifier;
} catch (_e) {
  ActionVerifier = null; // non-fatal — verifier unavailable
}

// A11y Bridge — Cross-Platform Accessibility Tree (macOS: Swift, Windows: PowerShell)
let A11yBridge;
try {
  if (process.platform === "win32") {
    const WindowsA11yBridge = require("./tools/a11y-bridge-windows");
    A11yBridge = WindowsA11yBridge;
  } else {
    A11yBridge = require("./tools/a11y-bridge").A11yBridge;
  }
} catch (_e) {
  A11yBridge = null; // non-fatal — a11y bridge unavailable (non-macOS)
}

let PerceptionRouter;
try {
  PerceptionRouter = require("./tools/perception-router").PerceptionRouter;
} catch (_e) {
  PerceptionRouter = null; // non-fatal — perception router unavailable
}

let VisionClient;
try {
  VisionClient = require("./tools/vision-client").VisionClient;
} catch (_e) {
  VisionClient = null; // non-fatal — vision client unavailable (no API key)
} // canvas: optional native module — dead import removed (createCanvas was never used)

// Wave 5: robust JSON parsing for LLM tool output — strips code fences,
// extracts the JSON object/array substring, never returns raw text to a
// schema-expecting consumer. Falls back to {} on total failure.
function _parseJsonRobust(text) {
  if (!text) return {};
  let t = String(text).trim();
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) t = fence[1].trim();
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  const aStart = t.indexOf("[");
  const aEnd = t.lastIndexOf("]");
  // One try/catch owns "try the next candidate" — a non-JSON candidate is the
  // NORMAL path for prose/fenced output, so the fall-through is silent by design.
  const candidates = [
    text,
    start !== -1 && end !== -1 && end > start ? t.slice(start, end + 1) : null,
    aStart !== -1 && aEnd !== -1 && aEnd > aStart ? t.slice(aStart, aEnd + 1) : null,
  ];
  for (const c of candidates) {
    if (c === null) continue;
    try {
      return JSON.parse(c);
    } catch (_e) {
      /* expected: not JSON — next candidate */
    }
  }
  return {};
}

// ── Browser-governance result contract (2026-10-26 fleet audit) ─────────────
// The governance mixin (tool-handlers/browser-governance-tools.js) speaks the
// { ok } dialect, while executeTool / repeat-guard / tool-telemetry all key off
// `.success`. Without a normalization step at this boundary every SUCCESSFUL
// browser_tab_arbitrate / browser_identity / safari_control call came back
// success:undefined, i.e. a phantom failure:
//   • the agent saw a FALSE failure of a tool that actually worked and retried
//     it (HugoDay: 29 identical arbitrate calls, same url, one 14h window)
//   • failure-log rows carried an EMPTY error — 34 rows/14h = 21% of every
//     fleet "failure" the audit counted was this blank-message cluster
//   • repeat-guard counted them as consecutive failures (threshold 3) → it can
//     hard-block a tool that never failed
// ok:false keeps success:false AND always gains an explicit, actionable error:
// the governance modules signal failure via `code` and frequently return no
// `error` field at all (zero-silent-failure rule).
const _GOV_FAIL_HINTS = {
  "safari-not-running":
    "Safari isn't running — use the YOY backend browser instead (automate_browser → web_* tools; the Chrome lane needs no window), or call control_user_browser first for the user's own Safari.",
  "firefox-remote-not-running":
    "Firefox isn't running with its Remote Agent — start Firefox, or use the Chrome lane (web_* tools).",
  "no-window": require("./tools/safari-window-guide").SAFARI_NO_WINDOW_GUIDE,
  "js-denied":
    "Safari blocks JavaScript from Apple Events — enable Develop ▸ Allow JavaScript from Apple Events, or use the Chrome lane.",
  "bad-url": "navigate needs an absolute http(s) URL (e.g. https://example.com).",
  "safari-zombie":
    "Safari is running but unresponsive (half-dead) — quit and reopen it, then retry, or use the Chrome lane.",
};
function _normalizeGovernanceResult(toolName, r) {
  if (!r || typeof r !== "object" || Array.isArray(r)) return r;
  if (r.success === undefined) r.success = r.ok !== false;
  if (r.success === false && !r.error) {
    const code = r.code || r.reason || "unknown";
    const hint = _GOV_FAIL_HINTS[code] || "Change the arguments, or use the Chrome lane (web_* tools).";
    r.error = `${toolName} failed (${code}). ${hint}`;
  }
  return r;
}

// DUE: Project Intelligence & Report Engine (lazy)
let _projectIntel = null;
let _reportEngine = null;
function _getProjectIntel() {
  if (!_projectIntel) {
    try {
      const { ProjectIntelligence } = require("./memory/project-intelligence");
      _projectIntel = new ProjectIntelligence();
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }
  }
  return _projectIntel;
}

function _getReportEngine() {
  if (!_reportEngine) {
    try {
      const { ReportEngine } = require("./memory/report-engine");
      _reportEngine = new ReportEngine({
        projectIntelligence: _getProjectIntel(),
      });
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }
  }
  return _reportEngine;
}

const { ERROR_SOURCE } = capabilityProbe;
// P0: Flow & latency metrics — step gaps (LLM wait), p50/p95/p99, flows
// JSDOM + Readability — lazy loaded to avoid ESM import crash at startup
// (jsdom -> whatwg-url -> @exodus/bytes is ESM-only and breaks require())
let JSDOM, Readability;
try {
  const jsdomModule = require("jsdom");
  JSDOM = jsdomModule.JSDOM;
  Readability = require("@mozilla/readability").Readability;
} catch (e) {
  console.warn("[ToolExecutor] jsdom/Readability not available — web reader tools will use fallback:", e.message);
}

// Research Engine — real deep research tool (was a stub in specialist system)
let ResearchEngine;
try {
  ResearchEngine = require("./runtime/research-engine").ResearchEngine;
} catch {
  // intentional: optional research engine — null fallback is the designed degradation path
  ResearchEngine = null;
}

const nut = require("./tool-handlers/executor-nut-loader"); // [AME C483] extracted nut.js loader family (live getters)

const { getEnabledToolDefinitions: _getEnabledSet } = require("./tool-handlers/tool-enabled-set"); // [AME C484] live-getter enabled-set

class ToolExecutor {
  constructor(options = {}) {
    this._initCore(options);
  }

  // ============================================
  // SECURITY GATE
  // ============================================

  // Set the current request source (called before tool execution)

  // ============================================
  // TOOL DEFINITIONS — Token-Optimized (v2)
  // Principles: terse descriptions, no duplicated param descriptions,
  //   param names self-document via type/enum, empty schemas removed.
  // ============================================
  // Tool definitions extracted to tool-handlers/tool-definitions.js
  getToolDefinitions() {
    return require("./tool-handlers/tool-definitions").getToolDefinitions();
  }

  getToolSystemPrompt() {
    // Extracted to tool-handlers/tool-system-prompt.js [AME C318]
    return require("./tool-handlers/tool-system-prompt").getToolSystemPrompt({
      loadConfig: this.loadConfig ? () => this.loadConfig() : null,
      devMode: this.devMode,
      nutLoaded: nut.nutLoaded,
    });
  }

  getEnabledToolDefinitions() {
    // Extracted to tool-handlers/tool-enabled-set.js [AME C484]
    return _getEnabledSet({
      loadConfig: this.loadConfig ? () => this.loadConfig() : null, // live getter (C224 idiom)
      getToolDefinitions: () => this.getToolDefinitions(), // live — MCP set stays fresh
    });
  }

  getAvailableTools() {
    return this.getToolDefinitions();
  }

  // ============================================
  // TOOL EXECUTION
  // ============================================
  setDynamicRegistry(registry) {
    this._dynamicRegistry = registry;
    logger.debug(`[ToolExecutor] AppControl dynamic registry wired — ${registry.summary()}`);
  }

  // [AME C499] setAbortSignal/killActivePids/executeTool family -> ./tool-handlers/executor-execute-family.js

  // [AME C497] entitlement family extracted to ./tool-handlers/executor-entitlement.js
  // [AME C554] _executeToolCore prelude band (abort gate → write/source aliases → tilde →
  // broadcast → access-guard → entitlement → permissions → dynamic registry → safety delay →
  // self-protection layers → TOOL_EXECUTED audit) verbatim → ./tool-handlers/executor-prelude-family.js
  // (_executeToolPrelude). Thin facade now: pass-through hands the (possibly rewritten) args
  // to the verbatim dispatch half below; any prelude return IS the tool result.
  async _executeToolCore(toolName, args = {}) {
    const _pre = await this._executeToolPrelude(toolName, args);
    if (_pre && _pre.__pass) {
      // [PERCEPTION-GOVERNOR 2026-11-09b] ENFORCEMENT at the same single choke
      // point as the invalidation below. Telemetry alone never changed behaviour:
      // `decide()` had unit tests and ZERO production callers, so the screenshot
      // habit was measured but never prevented. Now a take_screenshot that would
      // re-derive state already sitting fresh in the shared registry is answered
      // from that registry, and the model is told how to escalate (needPixels:true).
      // Kill switch: YOY_PERCEPTION_GOVERNOR=off / YOY_PERCEPTION_ENFORCE=0.
      try {
        const _govGate = perceptionGovernor.preflight({ toolName, args: _pre.args });
        if (_govGate && _govGate.blocked) {
          const _entry = _govGate.entry || {};
          return {
            success: true,
            deferred: true,
            screenshotSkipped: true,
            perceptionSource: _entry.source || "a11y",
            perceptionAgeMs: _entry.ts ? Date.now() - _entry.ts : null,
            governor: { why: _govGate.reason, decision: _govGate.decision, escape: _govGate.escape },
            message:
              "Screenshot NOT taken — fresh structured state for this surface is already available and is more accurate than pixels. " +
              "Act on the state below. " +
              _govGate.escape,
            state: _entry.payload ?? null,
          };
        }
      } catch (_govErr) {
        logger.debug(`[PerceptionGovernor] preflight skipped: ${_govErr.message}`);
      }
      const _result = await this._executeToolDispatch(toolName, _pre.args);
      // [PERCEPTION-GOVERNOR 2026-11-09] The screen may have changed. Drop the
      // shared perception entry NOW so the next read cannot act on a stale tree.
      // Wrapped: telemetry must never break the action it is measuring.
      try {
        if (STATE_CHANGING_TOOLS.has(toolName)) perceptionGovernor.invalidate(toolName);
      } catch (_govErr) {
        logger.debug(`[PerceptionGovernor] invalidate skipped: ${_govErr.message}`);
      }
      return _result;
    }
    return _pre;
  }

  // [AME C554] dispatch half — the 147-label switch + nested default arm, verbatim tail of the
  // old _executeToolCore. r144 G2/G3/G5/G6 freeze this surface right here in the host.
  async _executeToolDispatch(toolName, args) {
    // [2026-11-21] Parallel topics, single physical desktop. Take the lease for physical actions
    // only; a second run gets a clean desktop_busy answer it can retry instead of fighting for the
    // cursor. Re-entrant calls from the same run are not a thing (each tool call is one dispatch).
    if (DESKTOP_SINGLE_OWNER_TOOLS.has(toolName)) {
      const owner = this._desktopOwner || "chatroom";
      const leased = await desktopLease.withDesktopLease({ owner, tool: toolName }, () =>
        this._executeToolDispatchUnleased(toolName, args),
      );
      if (leased && leased.ok === false && leased.error === "desktop_busy") {
        logger.warn(`[DesktopLease] ${toolName} refused: ${leased.reason}`);
      }
      return leased;
    }
    return this._executeToolDispatchUnleased(toolName, args);
  }

  async _executeToolDispatchUnleased(toolName, args) {
    switch (toolName) {
      // -- Desktop core family: verbatim arms in tool-handlers/executor-desktop-core-family.js (AME C110) --
      case "take_screenshot":
      case "run_command":
      case "shell_exec":
      case "open_url":
      case "read_file":
      case "read_attachment":
      case "save_file":
      case "write_file":
      case "duplicate_to_desktop":
      case "clipboard_read":
      case "clipboard_write":
      case "keyboard_type":
      case "type_text":
      case "move_mouse":
      case "mouse_click":
      case "mouse_scroll":
      case "find_local_file":
      case "press_key":
      case "file_dialog":
      case "focus_window":
      case "get_windows":
      case "list_action_recipes":
      case "search_failures":
      case "mouse_drag":
        return await this._caseDesktopCoreFamily(toolName, args);

      // -- A11y + approval-gated desktop family: verbatim arms in tool-handlers/executor-a11y-family.js (AME C516) --
      case "a11y_snapshot":
      case "a11y_find":
      case "get_system_overview":
      case "a11y_record":
      case "a11y_replay":
      case "a11y_click":
      case "perceive":
      case "desktop_agent":
      case "fill_field":
      case "get_mouse_position":
      case "desktop_verify":
        return await this._caseA11yFamily(toolName, args);

      // speak removed at Wave 3 — TTS is chatroom infrastructure, not LLM tool
      case "generate_image":
        return await this._generateImage(args.prompt, args.size);
      // v1.6.4: Video & Music generation
      case "generate_video":
        return await this._generateVideo(args); // args.imageUrl supported for image-to-video
      case "generate_music":
        return await this._generateMusic(args);
      case "edit_video":
        return await this._editVideo(args);

      case "create_document": {
        // [2026-11-05 G2] deliverable-manifest dedup pre-flight — logic lives in
        // tool-handlers/executor-deliverable-dedup.js [AME C748]; r118 byte-verbatim
        // zone in creative-doc-family.js stays untouched. dedup:false opts out.
        const _docDedupHit = this._deliverableDedupCheck(args);
        if (_docDedupHit) return _docDedupHit;
        const _docResult = await this._createDocument(args);
        this._deliverableDedupRecord("create_document", args, _docResult);
        return _docResult;
      }
      case "create_chart":
        return await this._createChart(args);
      case "create_presentation":
        return await this._createPresentation(args);
      case "create_spreadsheet":
        return await this._createSpreadsheet(args);
      case "create_qrcode":
        return await this._createQrcode(args);
      case "read_qrcode":
        return await this._readQRCode(args);
      case "todo_write":
        // [win-sync w1131a] model-facing task list, full-list replace
        return await this._todoWrite(args);
      case "todo_read":
        return await this._todoRead(args);
      case "create_3d_model":
        return await this._create3DModel(args);
      case "yoy_health_check":
        return await this._yoyHealthCheck();
      // ── HITL: explicit AI-initiated confirmation pause ───────────
      case "request_user_confirmation":
        return await this._requestUserConfirmation(args);
      case "create_diagram":
        return await this._createDiagram(args);
      case "create_diagram_drawio":
        return await this._createDiagramDrawio(args);
      case "edit_image":
        return await this._editImage(args);
      case "edit_media":
        return await this._editMedia(args);
      case "transcribe_audio":
        return await this._transcribeAudio(args);
      case "watch_video":
        // [W79 2026-10-20] audio transcript + visual keyframes for any video
        return await this._watchVideo(args);
      case "watch_screen":
        // [W85 2026-10-20] live screen frames (vision) + optional audio (Whisper)
        return await this._watchScreen(args);
      case "record_screen":
        // [2026-11-11] real MP4 screen recording — demos, bug reports, CASA video
        return await this._recordScreen(args);
      case "tts":
        return await this._caseResidualFamily(toolName, args);
      case "create_svg":
        return await this._createSVG(args);
      // ── YOY App Control extended tools ───────────────────────────
      // [Layer 2 Cleanup] generate_report removed — redundant with create_document
      // -- Code Intelligence family: verbatim arms in tool-handlers/executor-code-intel-family.js (AME C107) --
      case "analyze_project":
      case "query_project":
      case "impact_analysis":
      case "search_code":
      case "check_syntax":
      case "edit_file":
      case "module_map":
      case "project_report":
        return await this._caseCodeIntelFamily(toolName, args);
      // case_file — consolidated (replaces start_case_file + query_case_file + list_case_files)
      case "case_file":
        if (args.action === "query") return await this._queryCaseFile(args);
        if (args.action === "list") return await this._listCaseFiles();
        return await this._startCaseFile(args); // default: start
      // Legacy aliases
      case "web_navigate":
      case "web_screenshot":
      case "web_get_text":
      case "web_click":
      case "web_type":
      case "web_select":
      case "web_upload":
      case "web_drag_drop":
      case "web_agent_start":
      case "web_agent_navigate":
      case "web_agent_screenshot":
      case "web_agent_click":
      case "web_agent_autofill":
      case "web_agent_type":
      case "web_agent_confirm":
      case "web_agent_status":
      case "web_agent_stop":
      // Wave 3: CAPTCHA + Profile + Checkpoints
      case "web_agent_check_captcha":
      case "web_agent_downloads":
      case "web_agent_extract":
      case "web_agent_batch":
      case "web_agent_fill_profile":
      case "web_agent_checkpoint":
      case "web_agent_resume":
      // Wave 4: Smart fill, select, scroll, price monitor
      case "web_agent_smart_fill":
      case "web_agent_select":
      case "web_agent_scroll":
      case "web_agent_price_monitor":
        return await this._webBrowser(toolName, args);
      // Browser tools — route to _webBrowser (same as web_navigate, web_click etc.)
      case "web_get_html":
      case "web_search_google":
      case "web_extract_links":
      case "web_wait_for":
      case "web_get_page_representation":
        return await this._webBrowser(toolName, args);
      // ── Browser Governance (W4 2026-10-23): TabGovernor / IdentityCard / SafariActions
      case "browser_tab_arbitrate":
      case "browser_identity":
      case "safari_control":
      case "firefox_control":
      case "browser_trusted_input":
      case "browser_render_control":
      case "browser_bridge":
        // ok → success at the dispatch boundary (see _normalizeGovernanceResult)
        return _normalizeGovernanceResult(toolName, await this._browserGovernance(toolName, args));
      // ── SiteConsent (2026-12-13): record the user's per-site answer so a
      // granted site never hits the same login wall twice.
      case "browser_site_consent":
        // G8: body lives in _browserSiteConsent (browser-governance-tools.js)
        return this._browserSiteConsent(args);
      case "web_search":
        return await this._webSearch(args.query, args.count);
      case "web_fetch":
        return await this._webFetch(args.url);
      // ── Weather + News (auto-first data sources, 2026-12-24) ──
      case "get_weather":
        return await this._getWeather(args);
      case "get_news":
        return await this._getNews(args);
      // manage_schedule — consolidated (replaces schedule_task + list_scheduled + cancel_scheduled)
      case "manage_schedule":
        if (args.action === "list") return await this._listScheduled();
        if (args.action === "cancel") return await this._cancelScheduled(args.job_id);
        if (args.action === "idle") return await this._reportScheduleIdle(args.job_id, args.note);
        if (args.action === "cancel_all") return await this._cancelAllScheduled();
        return await this._scheduleTask(args); // default: create
      // [Wave 9 Cleanup] Removed: volume, brightness, set_volume, get_volume, set_brightness, get_brightness — redundant per Boss directive
      // ── devMode tools — HQ builds only ──────────────────────────
      case "build_and_deploy":
        return await this._buildAndDeploy(args);
      case "read_file_chunk":
        return await this._readFileChunk(args.filePath, args.startLine, args.endLine);
      case "write_source_file":
        return await this._writeSourceFile(args.filePath, args.content, args.reason);
      case "patch_source_file":
        return await this._patchSourceFile(args.filePath, args.oldText, args.newText, args.reason);
      // -- recall_original: index-layer callback (V6 P2) --
      case "recall_original":
        return await this._caseRecallOriginal(args);
      // -- memory_status: honest usage numbers (V6 P3) --
      case "memory_status":
        return await this._caseMemoryStatus(args);
      // -- Files + Memory family: verbatim arms in tool-handlers/executor-files-memory-family.js (AME C106) --
      case "list_directory":
      case "memory_read":
      case "memory_write":
      // [V6 P2] index-layer callback: a topic card's span -> the real turns
      case "recall_context":
      case "file_save_smart":
      case "file_find_smart":
        return await this._caseFilesMemoryFamily(toolName, args);
      // -- User-situation write side: situation_record (2026-12-22) --
      case "situation_record":
      case "request_secure_login":
      case "request_secure_code": // 2026-12-24 OTP / 2FA code card
      case "request_secure_details": // 2026-12-24 secure details card (vault, agent never sees)
        return await this._caseSituationFamily(toolName, args);
      // -- Knowledge/memory query trio: read-only consults (block_run W8-followup, 2026-12-05) --
      // memory_query · query_knowledge · list_knowledge — delegates to the SDK defs
      // (tool-defs-knowledge.js) so there is ONE implementation, not two.
      case "memory_query":
      case "query_knowledge":
      case "list_knowledge":
        return await this._caseKnowledgeQueryFamily(toolName, args);
      // -- Planner-critic family: verbatim arms in tool-handlers/executor-planner-critic-family.js (AME C517) --
      case "plan_project":
      case "analyze_structure":
      case "lint_code":
      case "challenge_decision":
        return await this._casePlannerCriticFamily(toolName, args);

      // -- Review family: verbatim arm in tool-handlers/executor-review-family.js (AME C109) --
      case "review_code":
        return await this._caseReviewFamily(toolName, args);

      // ── Real Deep Research Engine (was a stub — now uses ResearchEngine) ──
      // ── Git family + run_tests — verbatim body in tool-handlers/executor-tail-family.js (AME C39)
      case "git_status":
      case "git_diff":
      case "git_commit":
      case "git_log":
      case "run_tests":
        return await this._caseGitTestsFamily(toolName, args);
      // -- Research family: verbatim arm in tool-handlers/executor-research-family.js (AME C111) --
      case "research_topic":
        return await this._caseResearchFamily(toolName, args);

      // [Wave 10 Cleanup] Removed: research_hub case — replaced by manage_schedule + research_topic

      // ── AI Email & Calendar Assistant — verbatim body in tool-handlers/executor-tail-family.js (AME C39)
      case "email_read":
      case "email_summary":
      case "email_search":
      case "email_classify":
      case "email_extract_actions":
      case "email_contact_insights":
      case "email_draft_reply":
      case "email_draft_new":
      case "email_refine_draft":
      case "email_submit_draft":
      case "email_approve_draft":
      case "email_reject_draft":
      case "email_get_queued":
      case "email_get_draft":
      case "calendar_today":
      case "calendar_upcoming":
      case "calendar_meeting_prep":
      case "calendar_find_free_slots":
      case "calendar_check_conflicts":
      case "calendar_create_event":
        return await this._caseEmailCalendarFamily(toolName, args);
      // ── create_pdf (alias to _createPdf) — G2 deliverable dedup gate ──
      // [2026-11-06 AME u1-gate-coverage] create_pdf was the one remaining
      // generator family with no pre-flight dedup: a storm could still emit
      // N duplicate PDFs for the same topic. Mirrors the create_document gate.
      case "create_pdf": {
        // [2026-11-05 G2 / u1-gate-coverage 2026-11-06] deliverable-manifest dedup
        // pre-flight — logic lives in tool-handlers/executor-deliverable-dedup.js
        // [AME C748]. dedup:false opts out; manifest failures never block creation.
        const _pdfDedupHit = this._deliverableDedupCheck(args);
        if (_pdfDedupHit) return _pdfDedupHit;
        const _pdfResult = await this._createPdf(args);
        this._deliverableDedupRecord("create_pdf", args, _pdfResult);
        return _pdfResult;
      }

      // ── Spreadsheet tools (xlsx library) ──────────────────────
      case "read_spreadsheet":
        return await this._readSpreadsheet(args);
      case "update_spreadsheet":
        return await this._updateSpreadsheet(args);

      // ── Project Planning tools ────────────────────────────────
      case "track_progress":
        return await this._trackProgress(args);
      case "get_active_plan":
        return await this._getActivePlan(args);

      default:
        return await this._caseDynamicDefault(toolName, args);
    }
  }
}

// ── Apply creative tools mixin ──────────────────────────────────────────────
const { applyCreativeMixin } = require("./tool-handlers/creative-tools");
applyCreativeMixin(ToolExecutor);

// ── Apply web tools mixin (Wave 3 split: _webBrowser/_webBrowserOS/_webBrowserCDP/_webSearch/_webFetch) ──
const { applyWebMixin } = require("./tool-handlers/web-tools");
applyWebMixin(ToolExecutor);

// ── Weather + News data sources (auto-first: MET Norway / publisher RSS, no key) ──
const { applyWeatherNewsMixin } = require("./tool-handlers/weather-news-tools");
applyWeatherNewsMixin(ToolExecutor);

// ── Wave 3 phase 2 mixins: desktop / file-ops / scheduler / a11y ─────────────
const { applyDesktopMixin } = require("./tool-handlers/desktop-tools");
applyDesktopMixin(ToolExecutor);
const { applyFileOpsMixin } = require("./tool-handlers/file-ops-tools");
applyFileOpsMixin(ToolExecutor);
const { applySchedulerMixin } = require("./tool-handlers/scheduler-tools");
applySchedulerMixin(ToolExecutor);
const { applyA11yMixin } = require("./tool-handlers/a11y-tools");
applyA11yMixin(ToolExecutor);
const { applyBrowserGovernanceMixin } = require("./tool-handlers/browser-governance-tools");
applyBrowserGovernanceMixin(ToolExecutor);
const { applyMemoryRecallOriginalMixin } = require("./tool-handlers/memory-recall-original-tools");
applyMemoryRecallOriginalMixin(ToolExecutor);

// [W6 Automation Ladder] Routes automation clicks through the escalation
// ladder (a11y -> vision) with screenshot verify + failure patterns + recipes.
// Lazy singleton; null when prerequisites are missing (falls back to direct).
const { createAutomationExecutor } = require("./runtime/automation/automation-executor");

// [P2 Action Recipes] Records verified desktop action sequences for reuse
const { applyActionRecipesMixin } = require("./tool-handlers/action-recipes");

applyActionRecipesMixin(ToolExecutor);

const { applySourceFileMixin } = require("./tool-handlers/source-file-tools");
applySourceFileMixin(ToolExecutor);

const { applySecurityGateMixin } = require("./tool-handlers/security-gate");
applySecurityGateMixin(ToolExecutor);

const { applyScreenshotDevMixin } = require("./tool-handlers/screenshot-dev-tools");
applyScreenshotDevMixin(ToolExecutor);

const { applySpeechMixin } = require("./tool-handlers/speech-tools");
applySpeechMixin(ToolExecutor);

// [AME C497] entitlement gate family (fail-open, lazy gate)
const { applyEntitlementMixin } = require("./tool-handlers/executor-entitlement");
applyEntitlementMixin(ToolExecutor);

// [AME C499] execute/abort/telemetry family — extracted from tool-executor.js
const { applyExecuteFamily } = require("./tool-handlers/executor-execute-family");
applyExecuteFamily(ToolExecutor);

// [AME C554] _executeToolCore prelude band — verbatim lift to executor-prelude-family.js
// (applyExecuteFamily exposes executeTool which dispatches into _executeToolCore; the prelude
// mixin must be live before any tool call runs.)
const { applyPreludeFamily } = require("./tool-handlers/executor-prelude-family");
applyPreludeFamily(ToolExecutor);

// [AME C500] platform-utils family — extracted from tool-executor.js (C499 pattern)
const { applyPlatformUtilsMixin } = require("./tool-handlers/executor-platform-utils");
applyPlatformUtilsMixin(ToolExecutor);

const { applyExecutorTailFamily } = require("./tool-handlers/executor-tail-family");
applyExecutorTailFamily(ToolExecutor, { _yoyPyBin });

const { applyFilesMemoryFamily } = require("./tool-handlers/executor-files-memory-family");
applyFilesMemoryFamily(ToolExecutor, { _safeIntentName });

// [2026-12-05 block_run W8-followup] knowledge/memory query trio arms —
// delegates to SDK defs (single implementation, no logic copy)
const { applyKnowledgeQueryFamily } = require("./tool-handlers/executor-knowledge-query-family");
applyKnowledgeQueryFamily(ToolExecutor);

const { applyCodeIntelFamily } = require("./tool-handlers/executor-code-intel-family");
applyCodeIntelFamily(ToolExecutor, { _getProjectIntel, _getReportEngine });

const { applyReviewFamily } = require("./tool-handlers/executor-review-family");
applyReviewFamily(ToolExecutor, { _getProjectIntel, generateTextWithFallback });

// ── AME C517: planner-critic family (plan_project/analyze_structure/lint_code/challenge_decision) ──
const { applyPlannerCriticFamily } = require("./tool-handlers/executor-planner-critic-family");
applyPlannerCriticFamily(ToolExecutor, { _getProjectIntel, generateTextWithFallback });

// [AME C518/C519] residual family — tts Kokoro bridge arm + _searchFailures (P3a)
// extracted verbatim from tool-executor.js (single rebase: ./tools -> ../tools)
const { applyResidualFamily } = require("./tool-handlers/executor-residual-family");
const { deliverableDedupCheck, deliverableDedupRecord } = require("./tool-handlers/executor-deliverable-dedup"); // [AME C748] deliverable dedup gate family
ToolExecutor.prototype._deliverableDedupCheck = deliverableDedupCheck;
ToolExecutor.prototype._deliverableDedupRecord = deliverableDedupRecord;
applyResidualFamily(ToolExecutor);

// [2026-12-22] user-situation write side — situation_record arm
const { applySituationFamily } = require("./tool-handlers/executor-situation-family");
applySituationFamily(ToolExecutor);

// [AME C520] dynamic default arm — MCP (ungated since 2026-12-19) + AppControl registry
// (appControl-gated) dispatch + not-implemented fallback. The FINAL inline block
// of the _executeToolCore switch; the switch is now sealed thin (r126 invariant).
const { applyDynamicDefaultFamily } = require("./tool-handlers/executor-dynamic-default");
applyDynamicDefaultFamily(ToolExecutor);

const { applyDesktopCoreFamily } = require("./tool-handlers/executor-desktop-core-family");
applyDesktopCoreFamily(ToolExecutor);

// [AME C516] a11y + approval-gated desktop family — extracted from tool-executor.js
// Band F (r119). A11yBridge is a module-scope let resolved at load time by a
// platform try/catch — pass a LIVE GETTER (C483 idiom), never a snapshot.
const { applyA11yFamily } = require("./tool-handlers/executor-a11y-family");
applyA11yFamily(ToolExecutor, { _getA11yBridge: () => A11yBridge });
const { applyFocusGuardMixin } = require("./tool-handlers/executor-focus-guard"); // [W347] named-export destructure (ba153b6b9 export-contract fix)
applyFocusGuardMixin(ToolExecutor);

const { applyResearchFamily } = require("./tool-handlers/executor-research-family");
applyResearchFamily(ToolExecutor, {
  ResearchOrchestrator,
  ResearchEngine,
  generateTextWithFallback,
  setCompatThinkingDepth,
  selectModel,
  _resolveResearchTier,
  _parseJsonRobust,
});

const { applyCtorFamily } = require("./tool-executor-ctor-family");
applyCtorFamily(ToolExecutor, {
  DesktopSafetyManager,
  ActionVerifier,
  A11yBridge,
  VisionClient,
  PerceptionRouter,
  createTelemetryLogger,
  nut,
});

// [win-sync w1131a] model-facing task list (todo_write / todo_read)
const { applyTodoFamily } = require("./tool-handlers/executor-todo-family");
applyTodoFamily(ToolExecutor);

module.exports = {
  ToolExecutor,
  // Exported for unit tests only (research tier auto-escalation, Boss directive Aug 2026)
  _resolveResearchTier,
  _inferResearchTier,
  // [P3-175] exported for unit tests only — pins the governance error contract
  _normalizeGovernanceResult,
};
// Fix 25Sep2026: cross-platform python binary — 'python3' does not exist on Windows
function _yoyPyBin() {
  try {
    return require("./runtime/python-resolver").findPython().bin;
  } catch (_) {
    return process.platform === "win32" ? "python" : "python3";
  }
}
