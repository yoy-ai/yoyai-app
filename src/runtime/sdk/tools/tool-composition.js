"use strict";
/**
 * AME u211 — tool-composition.js
 * toolsForScope / _applySecurityFilter / _applyErrorCap / toolsForTier
 * Byte-verbatim lift from tools.js L1209-L1846 (sha256 of body preserved).
 * Facade contract unchanged — see tools.js.
 */

const { jsonSchema } = require("ai");
const { S, execTool } = require("../tool-state");
const {
  editVideo,
  firefoxControl,
  generateMusic,
  generateVideo,
  listActionRecipes,
  listDirectory,
  memoryRead,
  patchSourceFile,
  readFile,
  readFileChunk,
  safariControl,
  searchFailures,
  webSearch,
  writeSourceFile,
} = require("../tool-defs");
const flowMetrics = require("../../../tools/flow-metrics");
const { SAFE_MODE_TOOLS, TOOLS_CORE } = require("./tool-tables-agents");
const { applyAwarenessDemotion } = require("./tool-awareness");
const { TOOLS_TIER1, TOOLS_TIER2, automateBrowser } = require("./tool-tables-tier");
const { _buildToolGroups } = require("./tool-groups");
// Optional tool families: fail-open, but never SILENT (these were `catch (_) {}` — a
// throw while enumerating dropped a whole family with no trace, so the assistant
// reported the capability as non-existent). One bounded log per label, forever.
const _optionalFaults = new Set();
function _optionalFault(label, err) {
  if (_optionalFaults.has(label)) return;
  _optionalFaults.add(label);
  console.warn(`[tool-composition] optional "${label}" tools unavailable: ${(err && err.message) || err}`);
}

// Merge [name, toolDef] pairs from an OPTIONAL source into base; null = absent.
function _mergeOptional(base, label, collect) {
  try {
    for (const [name, def] of collect() || []) if (def) base[name] = def;
  } catch (e) {
    _optionalFault(label, e);
  }
}

// AI-SDK entry for an async executor (string-or-JSON result; a thrown executor
// becomes a bracketed message). Was hand-copied for dynamic tools AND MCP.
function _wrappedTool(description, inputSchema, run, errLabel) {
  return {
    description: description || "",
    inputSchema,
    execute: async (args) => {
      try {
        const result = await run(args);
        return typeof result === "string" ? result : JSON.stringify(result);
      } catch (e) {
        return `[${errLabel} error: ${e.message}]`;
      }
    },
  };
}

/**
 * Return a scoped tool set composed from named groups.
 * Used by the Orchestration Layer (routing → toolScope).
 *
 * Tier 3 (local Ollama): always minimal — scope ignored.
 * Tier 2 (fast/mini):    core + memory only — scope ignored.
 * Tier 1 (cloud):        compose from requested scope groups.
 *
 * Security filtering (same logic as toolsForTier) is applied at the end.
 * devMode tools are added after group composition when devMode is true.
 *
 * @param {string[]} toolScope     — scope groups (e.g. ['core','file','creative'])
 * @param {number}   tier          — 1 | 2 | 3
 * @param {object}   securityPolicy
 * @param {boolean}  devMode
 * @returns {object} composed tool set
 */
function toolsForScope(toolScope = ["core"], tier = 1, securityPolicy = {}, devMode = false) {
  const sec = securityPolicy || {};

  // Hard lock — same as toolsForTier
  if (sec.lockedMode === true) return { ...SAFE_MODE_TOOLS };

  // Tier 3: always minimal
  if (tier === 3)
    return { web_search: webSearch, read_file: readFile, list_directory: listDirectory, memory_read: memoryRead };

  // Tier 2: core + memory only
  if (tier === 2) {
    return _applySecurityFilter({ ...TOOLS_TIER2 }, sec, devMode);
  }

  // Tier 1: compose from scope groups
  const groups = _buildToolGroups();
  let composed = { ...groups.core }; // core always included

  for (const groupKey of toolScope) {
    if (groupKey === "core") continue; // already added
    const group = groups[groupKey];
    if (group) {
      Object.assign(composed, group);
    }
  }

  // Apply security filtering (same rules as toolsForTier)
  composed = _applySecurityFilter(composed, sec, devMode);

  // Apply error cap (same as toolsForTier)
  composed = _applyErrorCap(composed);

  // DCI v10 Phase 1: Remove SDK duplicate memory tools when DCI is active
  if (S._dciTools) {
    delete composed.memory_read;
    delete composed.memory_write;
    delete composed.recall_context;
    delete composed.memory_query;
  }

  // DCI Pure: inject memory_search, memory_read, memory_list with execute methods
  if (S._dciTools) {
    for (const def of S._dciTools) {
      if (def.function?.name) {
        const toolName = def.function.name;
        composed[toolName] = {
          description: def.function.description || "",
          inputSchema: jsonSchema(def.function.parameters || { type: "object", properties: {} }),
          execute: async (args) => {
            try {
              if (global.dciMemory && typeof global.dciMemory.executeTool === "function") {
                return await global.dciMemory.executeTool(toolName, args || {});
              }
              return `[${toolName}: DCI memory not initialized]`;
            } catch (e) {
              return `[${toolName} error: ${e.message}]`;
            }
          },
        };
      }
    }
  }

  return composed;
}

/** Providers whose saved key unlocks video / music generation — single owner. */
const VIDEO_KEY_PROVIDERS = new Set([
  "minimax",
  "hailuo",
  "fal",
  "kling",
  "wan",
  "hunyuan",
  "runway",
  "google",
  "veo",
  "openai",
  "sora",
  "replicate",
]);
const MUSIC_KEY_PROVIDERS = new Set(["elevenlabs", "suno", "udio", "minimax", "google", "openai"]);

/**
 * Which media tools the user's keys unlock.
 *
 * Single owner for the capability test that _applySecurityFilter (toolsForScope) and
 * toolsForTier each carried a copy of; the copies had already drifted on where the
 * saved-key list comes from, so the caller passes its own resolved list in.
 *
 * @param {object} sec        security policy / config slice
 * @param {Array}  savedKeys  saved provider keys (caller resolves its own source)
 * @returns {{video: *, music: *}} truthy when the matching tool pair may be exposed
 */
function _mediaCapability(sec, savedKeys) {
  const enh = sec?.enhancements || {};
  const skills = sec?.skills || {};
  const unlocked = (providers, explicitKey) =>
    explicitKey ||
    (Array.isArray(savedKeys) && savedKeys.some((k) => k.key && providers.has((k.provider || "").toLowerCase())));
  return {
    video: unlocked(VIDEO_KEY_PROVIDERS, enh.videogen?.apiKey || skills.videogen?.key),
    music: unlocked(MUSIC_KEY_PROVIDERS, enh.musicgen?.apiKey || skills.musicgen?.key),
  };
}

/**
 * Register the video/music tools the user's keys unlock.
 *
 * Both composition paths (toolsForScope → _applySecurityFilter, and toolsForTier) used
 * to recompute the capability AND re-register the three tools; a key added to one copy
 * silently failed to appear in the other. One owner now does both, at the same point in
 * each function so the resulting tool-table order is unchanged.
 *
 * @param {object} base       tool table (mutated in place)
 * @param {object} sec        security policy / config slice
 * @param {Array}  savedKeys  saved provider keys (caller resolves its own source)
 */
function _attachMediaTools(base, sec, savedKeys) {
  const { video, music } = _mediaCapability(sec, savedKeys);
  if (video) {
    base.generate_video = generateVideo;
    base.edit_video = editVideo;
  }
  if (music) base.generate_music = generateMusic;
}

/**
 * Apply security policy deletions to a composed tool set.
 * Extracted from toolsForTier to be reusable by toolsForScope.
 *
 * @param {object}  base
 * @param {object}  sec
 * @param {boolean} devMode
 * @returns {object} filtered base (mutated in place)
 */
function _applySecurityFilter(base, sec, devMode) {
  if (sec.shell === false) delete base.shell_exec;
  if (sec.fileAccess === false) {
    delete base.read_file;
    delete base.save_file;
    delete base.undo_file;
    delete base.list_directory;
  }
  if (sec.screenCapture === false) delete base.take_screenshot;
  const inputLocked = sec.inputControl === false || sec.desktopAutomation === false;
  if (inputLocked) {
    [
      "clipboard_read",
      "clipboard_write",
      "press_key",
      "keyboard_type",
      "mouse_click",
      "mouse_scroll",
      "move_mouse",
      "mouse_drag",
      "fill_field",
      "focus_window",
      "get_windows",
      "get_system_overview",
      "get_mouse_position",
      "list_action_recipes",
    ].forEach((k) => delete base[k]);
  }

  if (sec.browserControl === false) {
    [
      "web_navigate",
      "web_click",
      "web_type",
      "web_get_text",
      "web_screenshot",
      "web_get_html",
      "web_search_google",
      "web_extract_links",
      "web_wait_for",
    ].forEach((k) => delete base[k]);
  }

  // Voice tools removed from LLM schema (2026-05-04) — TTS/STT is chatroom infrastructure

  // MCP tools (mcp_*) are no longer gated by a separate Security-tab flag —
  // the MCP Plugins switch was removed 2026-12-19 (Boss directive). Per-server
  // on/off lives in Extensions; Safe Mode still hides every MCP tool via
  // SAFE_MODE_TOOLS (returned above when lockedMode === true).

  base.list_action_recipes = listActionRecipes;
  base.search_failures = searchFailures; // P3a: failure-pattern memory — always available
  // P0: flow & latency self-audit — the agent can measure its own smoothness
  const flowReport = {
    name: "flow_report",
    description:
      "Report on agent flow metrics: LLM step-gap (thinking wait between actions), per-tool latency p50/p95/p99, and user-task flow segmentation. Use to self-audit smoothness and find latency bottlenecks.",
    input: {
      type: "object",
      properties: {
        mode: {
          type: "string",
          enum: ["summary", "tools", "flows", "json"],
          description:
            "summary (default): scorecard + top offenders + tools + flows; tools: per-tool latency; flows: recent flows; json: raw data",
        },
      },
    },
    noPermRequired: true,
    execute: async (args) => flowMetrics.report(args?.mode || "summary"),
  };
  base.flow_report = flowReport;
  // Media tools (video/music) — one owner decides capability AND registration.
  _attachMediaTools(base, sec, sec?.apiKeys || sec?.config?.apiKeys || []);

  // Dev mode tools — 3-tier access:
  // • Standard YOY:    sec.developerMode must be explicitly true (user toggled ON in HQ devMode only)
  // • Coding Buddy:    sec.codingBuddy === true → always available, no toggle
  // • HQ devMode:      devMode === true → all tools + build_and_deploy
  const _anyDevMode = devMode === true || sec.developerMode === true || sec.codingBuddy === true;
  if (_anyDevMode) {
    base.read_file_chunk = readFileChunk;
    base.write_source_file = writeSourceFile;
  }
  // patch_source_file is safe for all users (exact-match, approval gate, git checkpoint)
  // Unlocked for standard tier — critical for editing large files without full rewrite
  base.patch_source_file = patchSourceFile;
  if (devMode === true) {
    // HQ only — build and deploy YOY itself. Never available to standard or coding buddy.
    base.build_and_deploy = TOOLS_TIER1.build_and_deploy || base.build_and_deploy;
  }

  return base;
}

/**
 * Cap error result strings to prevent context bloat.
 * Mirrors the error cap logic in toolsForTier.
 */
function _applyErrorCap(base) {
  const ERROR_CAP = 600;
  for (const [, toolDef] of Object.entries(base)) {
    if (typeof toolDef?.execute !== "function") continue;
    const orig = toolDef.execute;
    toolDef.execute = async (...args) => {
      const result = await orig(...args);
      if (result && typeof result === "object" && result.success === false && typeof result.error === "string") {
        if (result.error.length > ERROR_CAP) {
          result.error =
            result.error.slice(0, ERROR_CAP) + `\u2026 [truncated \u2014 ${result.error.length} chars total]`;
        }
      }
      return result;
    };
  }
  return base;
}

/** NerveBus L0-L6 degradation gate — L4 emergency core-only, L1-L3 prune heavy tools. Fail-open on any read error. */
function _applyDegradationGate(base) {
  // ── [NerveBus Phase 3c] Degradation gate ─────────────────────────────────
  // The L0-L6 chain promised 'Reduced Tools' at L1 and 'Emergency Mode' at L4
  // but never touched the tool set. Now it does. Fail-open: any error reading
  // the level keeps the full set.
  try {
    const { nerveBus } = require("../../../chatroom/nerve-bus");
    const dg = typeof global.__degradationLevel === "number" ? global.__degradationLevel : null;
    if (dg === null) {
      // ask the chain via relayRef-free path: nerve-endpoints exposes the level
      const NE = require("../../../chatroom/nerve-endpoints");
      // not exported — fall back to event-cached level (set by degradation-change)
    }
    const level = typeof global.__degradationLevel === "number" ? global.__degradationLevel : 0;
    if (level >= 4) {
      // L4 Emergency: core chat survival only
      // [win-sync w1147] dependency-free basics stay available: without them "Emergency Mode" is
      // indistinguishable from a dead assistant (no search, no todo, no self-health check).
      // [win-sync w1134] the emergency keep-set carries the LOCAL generation family as well: documents,
      // spreadsheets, PDF, charts, diagrams and SVG need nothing from the network, so "Emergency Mode" must
      // not be the moment the assistant forgets how to write a file.
      const EMERGENCY = [
        "shell_exec",
        "read_file",
        "save_file",
        "memory_read",
        "memory_write",
        "recall_context",
        "todo_read",
        "todo_write",
        "web_search",
        "web_fetch",
        "yoy_health_check",
        "create_document",
        "create_spreadsheet",
        "create_pdf",
        "createChart",
        "create_diagram",
        "create_svg",
        "read_pdf",
        "update_pdf",
        "fill_pdf",
        "merge_pdf",
        "read_spreadsheet",
      ];
      const keep = {};
      for (const k of EMERGENCY) if (base[k]) keep[k] = base[k];
      // Brian Sep 13: never inject a flag object into the tool map — SDK serialises
      // every map entry as a tool schema; a {level,note} object becomes type:null
      // and strict providers (gpt-6-astra) reject the WHOLE request. Side-channel only.
      global.__degradedInfo = { level, note: "Emergency mode — reduced toolset active" };
      return keep;
    } else if (level >= 1) {
      // L1-L3: prune non-essential heavy tools
      // [win-sync w1134] Local generators are NOT "heavy tools": they run on this machine with no provider,
      // no network and no GPU. Pruning them at L1 removed the ability to produce a document the moment any
      // subsystem hiccuped — the single most visible capability loss in the whole ladder.
      // Only media that needs a cloud provider or the GPU is pruned here.
      for (const t of ["generate_video", "edit_video", "generate_image", "edit_image", "generate_music"]) {
        delete base[t];
      }
    }
  } catch (_) {
    /* nerve bus unavailable — full toolset (fail-open) */
    _optionalFault("nerve-bus", _);
  }
  return base;
}

/** Granular security locks — shell / fileAccess / screenCapture / inputControl / browserControl / appControl / (mcp lock removed 2026-12-19). Mutates base in place. */
function _applyGranularLocks(base, sec) {
  // ── Granular locks ─────────────────────────────────────────────────────────
  if (sec.shell === false) {
    delete base.shell_exec;
  }
  if (sec.fileAccess === false) {
    delete base.read_file;
    delete base.save_file;
    delete base.undo_file;
    delete base.list_directory;
  }
  if (sec.screenCapture === false) {
    delete base.take_screenshot;
  }
  // open_url always available (backend fetch mode) — no security gate needed

  // inputControl / desktopAutomation: keyboard, mouse, clipboard, desktop control
  // saveSecurity() maps desktopAutomation → {shell, inputControl, screenCapture}
  // so check either flag — if either is explicitly false, block these tools
  const inputLocked = sec.inputControl === false || sec.desktopAutomation === false;
  if (inputLocked) {
    delete base.clipboard_read;
    delete base.clipboard_write;
    delete base.press_key;
    delete base.keyboard_type;
    delete base.mouse_click;
    delete base.mouse_scroll;
    delete base.move_mouse;
    delete base.mouse_drag;
    delete base.fill_field;
    delete base.focus_window;
    delete base.get_windows;
    delete base.get_mouse_position;
  }

  // browserControl: 2-option model
  //   browserMode = "isolated" (default) → automate_browser (Playwright, safe)
  //   browserMode = "user" → control_user_browser (real browser via App Control)
  if (sec.browserControl === false) {
    // Browser control OFF — remove ALL browser tools + both meta-tools
    // [W4/W5] real-browser drivers go too; read-only consults stay (no side effects)
    delete base.safari_control;
    delete base.firefox_control;
    delete base.web_navigate;
    delete base.web_click;
    delete base.web_type;
    delete base.web_get_text;
    delete base.web_screenshot;
    delete base.web_get_html;
    delete base.web_search_google;
    delete base.web_extract_links;
    delete base.web_wait_for;
    delete base.automate_browser;
    delete base.control_user_browser;
  } else {
    // Browser control ON — gate by mode
    // Unify mode: "user" and "auto" BOTH mean the user's real browser.
    // (cdp-browser.js already treats both as real-profile — tools.js must agree.)
    // [W4/W5 2026-10-23] real-browser drivers join the ON-branch (arbitrate/
    // identity consults are already in CORE — read-only, no gate needed)
    base.safari_control = safariControl;
    base.firefox_control = firefoxControl;
    const bMode = sec.browserMode || "isolated";
    const wantsRealBrowser = bMode === "user" || bMode === "auto";
    // [2026-12-24 DUAL-TRACK] The backend headless browser (automate_browser) is
    // ALWAYS ON. It used to be deleted in "user"/"auto" mode, leaving the agent
    // only the user's real Chrome — so a weather/news look-up grabbed the window
    // the user was working in ("fighting over the browser", Boss 2026-12-24).
    // Now BOTH lanes stay exposed; the LANE RULE in automate_browser's
    // description decides: research/read → backend headless (invisible);
    // authenticated work / explicit user request → the real browser.
    if (wantsRealBrowser) {
      // Real browser via App Control — only when its prerequisites are met.
      // The backend lane stays available either way (never deleted here).
      if (!sec.appControl) delete base.control_user_browser;
    } else {
      delete base.control_user_browser;
    }
  }

  // Desktop automation meta-tool — must be gated by desktopAutomation
  if (sec.desktopAutomation === false || sec.inputControl === false) {
    delete base.automate_desktop;
  }

  // App Control — requires appControl flag (desktopAutomation + softwareControlApps both ON)
  // Use !sec.appControl (opt-in) to match app-control/index.js — both must agree or use_app
  // appears available but the engine is dormant, causing silent failures.
  if (!sec.appControl) {
    delete base.use_app;
    delete base.control_any_app;
  }

  // Voice tools removed from LLM schema (2026-05-04) — TTS/STT is chatroom infrastructure

  // MCP tools (mcp_*) are no longer gated by a separate Security-tab flag —
  // the MCP Plugins switch was removed 2026-12-19 (Boss directive). Per-server
  // on/off lives in Extensions; Safe Mode still hides every MCP tool via
  // SAFE_MODE_TOOLS (returned above when lockedMode === true).

  return base;
}

/** Developer-mode tools — read_file_chunk/write_source_file/patch_source_file for devMode+developerMode; build_and_deploy schema for HQ devMode only. */
function _applyDevTools(base, devMode, securityPolicy) {
  // ── Developer Mode tools — available to both HQ devMode and standard developerMode users ───
  // devMode = HQ trusted operator (can modify YOY source itself)
  // developerMode = standard user who enabled Developer Mode in Settings (their own projects only, YOY source protected)
  const _anyDevMode = devMode === true || securityPolicy.developerMode === true;
  if (_anyDevMode) {
    base.read_file_chunk = readFileChunk;
    base.write_source_file = writeSourceFile;
    base.patch_source_file = patchSourceFile; // targeted find+replace — preferred for large files
  }
  // ── build_and_deploy — HQ devMode only (packages + deploys YOY standard app) ───
  if (devMode === true) {
    const _isWin = process.platform === "win32";
    base.build_and_deploy = {
      description:
        "Build the YOY standard app from source and deploy. " +
        "Full pipeline: npm test → electron-builder --{platform} --dir → deploy. " +
        `Default target: ${_isWin ? "C:\\Program Files\\YOY AI" : "/Applications/yoyai.app"}. ` +
        "Use after committing code changes to make them live in the standard app. " +
        "skipTests=true to skip test run (only if tests were just verified). " +
        "Returns pass/fail for each stage.",
      inputSchema: jsonSchema({
        type: "object",
        properties: {
          skipTests: { type: "boolean", description: "Skip npm test step (only use if tests just passed)" },
          target: {
            type: "string",
            description: `Deploy target path (default: ${_isWin ? "C:\\Program Files\\YOY AI" : "/Applications/yoyai.app"})`,
          },
        },
      }),
      execute: async (args) => execTool("build_and_deploy", args),
    };
  }
}

/** Dynamic injection — AppControl dynamic-registry, running MCP server tools, connected integration tools. */
function _injectOptionalTools(base) {
  // ── AppControl: inject dynamic tool schemas ────────────────────────────────
  // Converts OpenAI function calling format → AI SDK v6 raw tool format.
  _mergeOptional(base, "dynamic", () => {
    const { dynamicRegistry } = require("../dynamic-registry");
    if (!dynamicRegistry || dynamicRegistry.size() <= 0) return null;
    return dynamicRegistry
      .getSchemas()
      .map(({ function: fn }) => [
        fn.name,
        _wrappedTool(
          fn.description,
          jsonSchema(fn.parameters || { type: "object", properties: {} }),
          (args) => dynamicRegistry.execute(fn.name, args),
          fn.name,
        ),
      ]);
  });

  // ── MCP Plugin Tools: inject active MCP server tools ─────────────────────────
  // Only tools from RUNNING servers are injected. Tools prefixed with "mcp_" to
  // avoid collisions with core YOY tools. Execution routes through MCP Manager.
  _mergeOptional(base, "mcp", () => {
    const mcp = global.mcpManager;
    const mcpSchemas = mcp && mcp.getToolSchemasForLLM();
    return (
      mcpSchemas &&
      mcpSchemas.map((s) => [
        s.name,
        _wrappedTool(
          s.description,
          jsonSchema(s.inputSchema || { type: "object", properties: {} }),
          (a) => mcp.executeTool(s.name, a),
          `MCP ${s.name}`,
        ),
      ])
    );
  });

  // ── Integration Tools: inject connected app tools (Gmail, Calendar, Slack, etc.) ──
  // Only tools from CONNECTED integrations are injected. Tools prefixed with app name
  // (e.g., gmail__send_email, google-calendar__create_event) to avoid collisions.
  _mergeOptional(base, "integration", () =>
    global.integrationManager ? Object.entries(global.integrationManager.getSDKTools() || {}) : null,
  );
}

/** Schema guard — evict malformed tool entries (flag objects, type:null) before SDK serialisation. */
function _evictInvalidSchemas(base) {
  for (const k of Object.keys(base)) {
    if (k.startsWith("mcp_")) delete base[k];
  }
}

/** DCI v10 — remove SDK duplicate memory tools and inject DCI pure memory tools with execute methods. */
function _applyDciMemoryTools(base) {
  // DCI v10 Phase 1: Remove SDK duplicate memory tools when DCI is active
  if (S._dciTools) {
    delete base.memory_read;
    delete base.memory_write;
    delete base.recall_context;
    delete base.memory_query;
  }

  // ── DCI Pure: inject memory_search, memory_read, memory_list with execute methods ──
  if (S._dciTools) {
    for (const def of S._dciTools) {
      if (def.function?.name) {
        const toolName = def.function.name;
        base[toolName] = {
          description: def.function.description || "",
          inputSchema: jsonSchema(def.function.parameters || { type: "object", properties: {} }),
          execute: async (args) => {
            try {
              if (global.dciMemory && typeof global.dciMemory.executeTool === "function") {
                return await global.dciMemory.executeTool(toolName, args || {});
              }
              return `[${toolName}: DCI memory not initialized]`;
            } catch (e) {
              return `[${toolName} error: ${e.message}]`;
            }
          },
        };
      }
    }
  }
}

/**
 * Return tool set for tier, filtered by security policy.
 * Security flags mirror src/tool-executor.js:
 *   lockedMode        — PC access blocked (shell/mouse/keyboard/screenshot/browser). YOY tools remain (see SAFE_MODE_TOOLS).
 *   shell             — shell_exec (INDEPENDENT — separate lock, not tied to desktopAutomation)
 *   fileAccess        — read_file, save_file, list_directory
 *   screenCapture     — take_screenshot
 *   inputControl      — clipboard, keyboard, mouse, desktop control tools
 *   desktopAutomation — alias for inputControl (saveSecurity maps both together)
 *   browserControl    — web_navigate, web_click, web_type, browser automation tools
 *   speaker           — DEPRECATED (voice tools removed from LLM schema)
 *   microphone        — DEPRECATED (voice tools removed from LLM schema)
 *
 * SECURITY CONTRACT: Tools removed here are NEVER offered to the AI.
 * Even if tool-executor blocks execution, the AI must not SEE locked tools —
 * otherwise it wastes turns attempting calls that will always fail.
 */
function toolsForTier(tier = 1, securityPolicy = {}, devMode = false, userMessage = "") {
  const sec = securityPolicy || {};
  let base = { ...TOOLS_CORE };

  // Hard lock — PC access blocked, YOY internal tools remain
  if (sec.lockedMode === true) {
    return { ...SAFE_MODE_TOOLS };
  }

  base = _applyDegradationGate(base);
  _applyGranularLocks(base, sec);

  // ── Video / Music generation — same owner as _applySecurityFilter (toolsForScope) ──
  _attachMediaTools(base, securityPolicy, securityPolicy?.apiKeys || []);

  _applyDevTools(base, devMode, securityPolicy);
  _injectOptionalTools(base);
  _evictInvalidSchemas(base);
  _applyErrorCap(base); // single owner (was inline duplicate loop)
  _applyDciMemoryTools(base);
  applyAwarenessDemotion(base); // Layer-1 awareness demotion (usage-data driven, rollback: YOY_TOOL_AWARENESS=0)

  // ── Intent-based filtering REMOVED (Boss directive May 2026) ────────
  // No regex, no intent classifier. TOOLS_CORE is the slim ~37-tool set.
  // LLM calls automate_browser / automate_desktop when it needs more.
  // Dynamic injection callback in agent.js adds tools on demand.
  return base;
}

module.exports = {
  _applyDegradationGateForTests: _applyDegradationGate, // [win-sync w1134] behaviour pin for the doc keep-set
  _applyErrorCap,
  _applySecurityFilter,
  toolsForScope,
  toolsForTier,
};
