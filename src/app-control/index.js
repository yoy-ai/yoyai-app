/**
 * YOY AppControl Engine v2.0 — CLI-First, Lazy-Load Architecture (PR #90)
 * ─────────────────────────────────────────────────────────────────────────────
 * VISION: Every installed app is a real AI tool. Always.
 *
 * ARCHITECTURE (PR #90 — lazy context loading):
 *   ONE tool in context: `use_app`           (~80 tokens, always)
 *   App context loaded on demand:
 *     use_app { app: "autocad" }             → returns AutoCAD's full capability doc
 *     use_app { app: "autocad", action: ".." } → executes
 *
 *   Why: 200 apps × 200 tokens = 40,000 tokens/turn at flat registration.
 *        Lazy load: 80 tokens always + 200 tokens only when app is needed.
 *
 * CONTROL PRIORITY ORDER (PR #722 — capability-first, accurate dispatch):
 *   1. APP_CAPABILITY_MAP template  → known apps with rich pre-built action sets
 *   2. CLI binary + `--help` parse  → self-documenting, most accurate
 *   3. sdef XML dictionary (macOS)  → authoritative for scriptable GUI apps
 *   4. open_only fallback           → launch + quit (works for any installed app)
 *
 *   All four execute via the same child_process.exec engine.
 *   AppleScript, PowerShell, REST via curl — they are all just CLI calls.
 *
 * PERMISSION GATE:
 *   Dormant until security.desktopAutomation = true.
 *   Once granted: scans, generates harnesses, registers use_app.
 * ─────────────────────────────────────────────────────────────────────────────
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const logger = require("../runtime/logger.js");
const { exec } = require("child_process");
const { promisify } = require("util");
const execAsync = promisify(exec);

const { APP_CAPABILITY_MAP, POWERSHELL_APP_MAP, getAppCapability, getOfferedActions } = require("./harness-generator");
// Live action names for an app, unioned across both capability maps.
// Used by the stale-ref guard: a cached context document must not advertise
// verbs the current maps no longer define.
function _liveActionNames(appName) {
  const names = new Set();
  for (const map of [APP_CAPABILITY_MAP, POWERSHELL_APP_MAP]) {
    const entry = map && map[appName];
    if (!entry) continue;
    for (const k of Object.keys(entry.actions || {})) names.add(k);
    for (const k of Object.keys(entry.actionMeta || {})) names.add(k);
  }
  return names.size ? [...names] : null;
}
const { appContextStore } = require("./app-context-store");
const { buildOpenOnlyHandoff } = require("../runtime/automation/open-only-handoff.js");
const { parseSdef } = require("./sdef-parser");
const { discoverCLI, formatCLICapabilities } = require("./cli-discovery");

// Tier 0: cli-anything-hub proven templates (101 apps, tested JSON output)
const { probeApp: probeCLITemplate } = require("./template-registry");

// ── Apps to SKIP — redundant (LLM handles natively) or zero automation value ─
const SKIP_APPS = new Set([
  "Calculator", // LLM does math
  "Font Book", // design-only
  "Chess", // game
  "Photo Booth", // camera, no useful automation
  "Migration Assistant", // one-time setup wizard
  "Boot Camp Assistant", // one-time setup wizard
  "Bluetooth File Exchange",
  "AirPort Utility",
  "Script Editor", // meta tool
  "Grapher", // math visualiser
  "DVD Player", // legacy
  "Automator", // meta tool
  "ColorSync Utility",
  "DigitalColor Meter",
  "Directory Utility",
  "Network Utility",
  "System Information",
  "Keychain Access",
  "Wireless Diagnostics",
  "System Preferences", // use defaults CLI instead
  "System Settings", // same
]);

// ── App scan paths per platform ─────────────────────────────────────────────
const APP_SCAN_PATHS = {
  darwin: [
    "/Applications",
    `${os.homedir()}/Applications`,
    "/Applications/Utilities",
    "/System/Applications",
    "/System/Applications/Utilities",
  ],
  win32: [
    "C:\\Program Files",
    "C:\\Program Files (x86)",
    `${os.homedir()}\\AppData\\Local`,
    `${os.homedir()}\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs`,
    "C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs",
  ],
  linux: ["/usr/bin", "/usr/local/bin", "/opt", "/usr/share/applications"],
};

// ── Well-known CLI binary names per app display name ────────────────────────
const CLI_NAMES = {
  "Visual Studio Code": "code",
  VSCode: "code",
  Cursor: "cursor",
  Git: "git",
  Python: "python3",
  Node: "node",
  FFmpeg: "ffmpeg",
  Homebrew: "brew",
  Docker: "docker",
  "GitHub Desktop": "gh",
};

// ── Built-in harnesses (ship with YOY — pre-tested quality) ─────────────────
const BUILT_IN_HARNESSES = {
  calculator: require("./harnesses/calculator"),
};

// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// [debt L1291] Single-owner helpers out of the use_app executor (CC 35 → budget 30).
// [2026-12-12] Grown from measured failures (agent-traces, 2026-08-30→12-03,
// 257 failed use_app results): 111 were "unknown action" (43.2%). The keys below
// are names the model really emitted (list_tabs 23, get_tabs 11, get_active_tab 7,
// tabs 6, get_current_tab 2 — 49 of the 111).
// NOT added, on purpose:
//   • "screenshot" (failed 9 times) — no app in the capability map offers a
//     "screenshot" action, so that alias could never fire; it stays an honest error.
//   • "list tabs" / "list-tabs" — a space or hyphen is not a key the lookup makes.

// RULES (each one learned from a wrong first attempt at this table):
//   • a key only ever maps to ONE real action, so it can never change what a
//     correct call does;
//   • NO alias whose target acts even when the model gave no target:
//     "Google Chrome" tab_switch defaults to index 1 (it would move the user's
//     active tab) and navigate defaults to google.com (it would leave the page the
//     user is on) — so "activate" / "activate_tab" / "tab_activate" / "tab_navigate"
//     stay errors rather than touch the user's browser. (Through the CDP arm a
//     tab_switch with no id is refused, which is the safe outcome — not a reason
//     to add the alias, because Chrome's map action is the AppleScript one.)
//   • an alias only applies when THIS app really offers the target, see
//     _normalizeAction. "Microsoft Edge" has no tab_list, so on Edge "list_tabs"
//     stays an honest error instead of becoming a different failing call.
const ACTION_ALIASES = {
  js: "execute_js",
  run_js: "execute_js",
  eval: "execute_js",
  url: "navigate",
  open_url: "navigate",
  goto: "navigate",
  reveal: "reveal_file",
  text: "get_text",
  html: "get_html",
  // tabs — read-only
  list_tabs: "tab_list",
  get_tabs: "tab_list",
  tabs: "tab_list",
  get_active_tab: "get_url",
  get_current_tab: "get_url",
};
// Lookup lower-cases the incoming action name, so a key with upper-case letters
// could never match. Normalise the keys here instead of throwing at module load —
// a load-time throw would stop the whole module from loading in production.
for (const k of Object.keys(ACTION_ALIASES)) {
  const lk = k.toLowerCase();
  if (lk !== k) {
    if (!(lk in ACTION_ALIASES)) ACTION_ALIASES[lk] = ACTION_ALIASES[k];
    delete ACTION_ALIASES[k];
  }
}
// Owns model-emitted → real action-name normalisation (and its one log line).
// `offered` is the list of action names THIS app has in the capability map, or
// null when the app is not in the map (CLI / open-only / built-in executors have
// no fixed list). Null ⇒ the alias IS applied (the executor then says whether it
// knows the name). Known and the target is missing ⇒ the name is left alone, so
// e.g. on "Microsoft Edge" "list_tabs" stays the error the model can read.
function _normalizeAction(action, offered) {
  const raw = String(action || "").toLowerCase();
  const target = ACTION_ALIASES[raw];
  if (!target) return action;
  if (offered && !offered.includes(target)) return action;
  if (target !== action) logger?.info?.(`[app-control] action alias: "${action}" -> "${target}"`);
  return target;
}
// Owns the `use_app { app: "list" }` rendering.
function _formatInstalledAppList(harnesses) {
  return `**Installed apps available via use_app:**\n${Array.from(harnesses.keys())
    .sort()
    .map((n) => `• ${n}`)
    .join("\n")}\n\nCall with just the app name (no action) to see what it can do.\nExample: { "app": "safari" }`;
}
// Owns capability routing: a rendered reply, or null when it did not handle.
async function _routeCapabilityRequest(capability) {
  try {
    const { routeCapability, formatRouteResult } = require("./capability-router");
    const tr = require("./template-registry");
    const results = await routeCapability(capability, () => tr.getInstalledCLISet());
    if (!results.length)
      return `❌ No capability match for "${capability}". Try { "app": "list" } to see installed apps.`;
    return formatRouteResult(results);
  } catch (err) {
    return `❌ Capability routing error: ${err.message}`;
  }
}
// Owns app-name resolution (W4 on-demand build) and the not-found message.
async function _resolveAppName(engine, rawApp) {
  const appName = engine._findApp(rawApp) || (await engine._generateOnDemand(rawApp));
  if (appName) return { appName };
  const s = engine._suggestApps(rawApp);
  // [2026-12-12] "chrome" used to fail 41 times with the answer ALREADY in the
  // message ("Did you mean: Google Chrome?") — the model then had to spend a
  // second call. When exactly ONE app matches, use it and say so. Two or more
  // matches stay a question: picking one silently could drive the wrong app.
  // Guard: the match must contain the whole query, so a 1-letter app name can
  // never be auto-matched by _suggestApps's 4-char prefix rule.
  const q = String(rawApp || "")
    .trim()
    .toLowerCase();
  // q must be non-empty: "".includes("") is true, so an empty name would
  // auto-run whatever the single harness happened to be.
  const exact = q && s.length === 1 && s[0].toLowerCase().includes(q) ? s[0] : null;
  if (exact) {
    logger?.info?.(`[app-control] app alias: "${rawApp}" -> "${exact}" (only match)`);
    return { appName: exact, aliasedFrom: rawApp };
  }
  const hint = s.length ? `Did you mean: ${s.join(", ")}?` : 'Call { "app": "list" } to see all available apps.';
  return { error: `❌ App "${rawApp}" not found.\n${hint}` };
}
// Owns executor materialisation, incl. the W4 rebuild when discovery raced an install.
async function _ensureExecutor(engine, appName) {
  const existing = engine._harnesses.get(appName);
  if (existing) return existing;
  const built = await engine._buildExecutorForApp(appName);
  if (typeof built !== "function") return undefined;
  engine._harnesses.set(appName, built);
  return built;
}
// [W7] Owns the ladder-first advisory probe for "click": null → direct executor.
async function _tryLadderClick(appName, params) {
  const desc = params && (params.description || params.text || params.label || params.name);
  if (!desc) return null;
  try {
    const { routeThroughLadder } = require("./ladder-bridge");
    const req = { action: "click", target: desc, app: appName };
    // W1222: opt-in goal — enables the completion judge for this click.
    if (params && typeof params.goal === "string" && params.goal.trim()) req.goal = params.goal.trim();
    const r = await routeThroughLadder(req);
    if (!r || !r.success) return null;
    return `✅ ${appName} clicked "${desc}" via ${r.rung && r.rung.key ? r.rung.key : "ladder"} ladder`;
  } catch (_) {
    return null; // advisory only — never block the direct path
  }
}

class AppControlEngine {
  constructor(opts = {}) {
    this.config = opts.config || opts || {};
    this.platform = os.platform();
    this._discovered = new Map(); // appName → { appPath, method }
    this._methods = new Map(); // appName → control method (observability)
    this._harnesses = new Map(); // appName → executor fn (internal, not exposed as tools)
    this._initialized = false;
    this._persistPath = path.join(os.homedir(), "Library", "Application Support", "yoyai", "app-control.json");
  }

  // ─────────────────────────────────────────────────────────────────────────
  // PUBLIC API
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Initialize — permission check → scan → register ONE use_app tool.
   * @param {DynamicToolRegistry} dynamicRegistry
   */
  async init(dynamicRegistry) {
    // ── Permission gate ────────────────────────────────────────────────────
    // [Boss directive 2026-12-13] ONE permission gates app control: "control the
    // computer" (desktopAutomation). The old second gate — sec.appControl, derived
    // from desktopAutomation AND softwareControlApps — made a FRESH INSTALL dormant
    // forever: configs written before that key existed have appControl === undefined,
    // so !sec.appControl returned true and use_app never registered. A user who had
    // granted full desktop automation still had a dead engine and ZERO log output.
    // softwareControlApps stays a stored field for back-compat but no longer gates.
    const sec = this.config?.security || {};
    if (!sec.desktopAutomation) {
      logger.debug("[AppControl] Dormant — Desktop Automation permission not granted.");
      return;
    }

    logger.debug("[AppControl] Initializing (Desktop Automation + Software Control: granted)...");
    try {
      await this._scanInstalledApps();
      await this._buildHarnesses();
      await this._registerUseAppTool(dynamicRegistry);
      await this._saveDiscovery();
      this._initialized = true;
      logger.debug(`[AppControl] ✅ Ready — ${this._harnesses.size} apps harnessed → 1 use_app tool`);
    } catch (err) {
      console.error("[AppControl] Init error (non-fatal):", err.message);
    }
  }

  /**
   * Session-start sync — detects new apps installed since last session.
   * Non-blocking, called from relay.js on new session detection.
   * @param {DynamicToolRegistry} dynamicRegistry
   */
  async syncSession(dynamicRegistry) {
    if (!this._initialized) return;
    try {
      const prevApps = this._loadSavedDiscovery();
      await this._scanInstalledApps();

      const newApps = [];
      for (const appName of this._discovered.keys()) {
        if (!prevApps.has(appName) && !SKIP_APPS.has(appName)) {
          newApps.push(appName);
        }
      }

      if (newApps.length > 0) {
        logger.debug(`[AppControl] 🆕 New apps: ${newApps.join(", ")}`);
        for (const appName of newApps) {
          const executor = await this._buildExecutorForApp(appName);
          if (executor) this._harnesses.set(appName, executor);
        }
        // Refresh use_app description with updated app list
        this._refreshUseAppDescription(dynamicRegistry);
      }

      await this._saveDiscovery();
    } catch (err) {
      console.error("[AppControl] syncSession error (non-fatal):", err.message);
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // PRIVATE — HARNESS BUILDING (CLI-first priority)
  // ─────────────────────────────────────────────────────────────────────────

  async _buildHarnesses() {
    // Built-in harnesses first (highest quality, pre-tested)
    for (const [id, harness] of Object.entries(BUILT_IN_HARNESSES)) {
      const execKey = Object.keys(harness).find((k) => typeof harness[k] === "function");
      if (execKey) {
        const displayName = id.charAt(0).toUpperCase() + id.slice(1);
        this._harnesses.set(displayName, harness[execKey]);
      }
    }

    // Auto-build executor for every discovered non-skipped app
    let built = 0;
    for (const [appName] of this._discovered.entries()) {
      if (SKIP_APPS.has(appName)) continue;
      if (this._harnesses.has(appName)) continue;

      const executor = await this._buildExecutorForApp(appName);
      if (executor) {
        this._harnesses.set(appName, executor);
        built++;
      }
    }

    // FIX: Register APP_CAPABILITY_MAP apps that weren't discovered by scanner.
    // These are pre-built rich action sets (Safari, Chrome, Calendar, Mail, etc.)
    // that should ALWAYS be available even if the scanner missed the .app bundle.
    let mapAdded = 0;
    // Platform-aware template registration:
    //   macOS -> AppleScript capability map | Windows -> PowerShell map (never mix)
    const _mapSource =
      this.platform === "win32" ? POWERSHELL_APP_MAP : this.platform === "darwin" ? APP_CAPABILITY_MAP : {};
    for (const [appName, capInfo] of Object.entries(_mapSource)) {
      if (SKIP_APPS.has(appName)) continue;
      if (this._harnesses.has(appName)) continue;
      if (capInfo.method === "applescript" && capInfo.actions && this.platform === "darwin") {
        this._harnesses.set(appName, _buildAppleScriptExecutor(appName, capInfo.actions));
        if (!this._discovered.has(appName)) {
          this._discovered.set(appName, { appPath: null, method: "applescript" });
        }
        mapAdded++;
      } else if (capInfo.method === "powershell" && capInfo.actions && this.platform === "win32") {
        this._harnesses.set(appName, _buildPowerShellExecutor(appName, capInfo.actions));
        if (!this._discovered.has(appName)) {
          this._discovered.set(appName, { appPath: null, method: "powershell" });
        }
        mapAdded++;
      }
    }
    if (mapAdded > 0) {
      logger.debug(`[AppControl] Registered ${mapAdded} CAPABILITY_MAP apps (not in scan)`);
    }
    logger.debug(
      `[AppControl] Built ${built} harnesses + ${mapAdded} map apps (+ ${Object.keys(BUILT_IN_HARNESSES).length} built-in)`,
    );
  }

  /**
   * Build executor for a single app using CLI-first priority.
   * Returns the executor fn, or null if app not controllable.
   */
  async _buildExecutorForApp(appName) {
    // Tier 0: cli-anything proven template (highest priority — tested, JSON output)
    try {
      const tplProbe = await probeCLITemplate(appName);
      if (tplProbe) {
        this._methods.set(appName, "cli-anything");
        return _buildCLITemplateExecutor(appName, tplProbe);
      }
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }

    // Priority 1 (FIXED): Known APP_CAPABILITY_MAP template — rich pre-built actions
    // These are GUARANTEED to be better than a raw CLI binary (e.g. Calendar has
    // create_event/list_events via AppleScript vs garbage "calendar" Unix binary)
    if (!this.platform || this.platform === "darwin" || this.platform === "win32") {
      const capInfo = getAppCapability(appName);
      if (capInfo && capInfo.actions) {
        if (capInfo.method === "applescript" && this.platform === "darwin") {
          this._methods.set(appName, "applescript-capability");
          return _buildAppleScriptExecutor(appName, capInfo.actions);
        }
        if (capInfo.method === "powershell" && this.platform === "win32") {
          this._methods.set(appName, "powershell-capability");
          return _buildPowerShellExecutor(appName, capInfo.actions);
        }
        // method/platform mismatch -> fall through to next priority
      }
    }

    // Priority 2: CLI binary (for apps WITHOUT pre-built action sets)
    const cliBinary = CLI_NAMES[appName] || appName.toLowerCase().replace(/\s+/g, "");
    let cliPath = null;
    try {
      const _whichCmd =
        this.platform === "win32" ? `where ${cliBinary} 2>nul` : `which ${cliBinary} 2>/dev/null || echo ""`;
      const { stdout } = await execAsync(_whichCmd, { timeout: 3000 });
      cliPath = stdout.trim();
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }

    if (cliPath) {
      this._methods.set(appName, "cli-binary");
      return _buildCLIExecutor(appName, cliPath);
    }

    // Priority 3: Any .app on Mac → generic AppleScript (open/quit/focus minimum)
    const appInfo = this._discovered.get(appName);
    if (appInfo && this.platform === "darwin" && appInfo.appPath) {
      this._methods.set(appName, "open-only");
      return _buildOpenOnlyExecutor(appName);
    }

    // Priority 4: Windows .exe → PowerShell open
    if (this.platform === "win32") {
      return _buildOpenOnlyExecutor(appName);
    }

    return null;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // PRIVATE — USE_APP TOOL REGISTRATION
  // ─────────────────────────────────────────────────────────────────────────

  async _registerUseAppTool(dynamicRegistry) {
    if (dynamicRegistry.has("use_app")) {
      this._refreshUseAppDescription(dynamicRegistry);
      return;
    }

    const appList = this._buildAppList();

    const schema = {
      type: "function",
      function: {
        name: "use_app",
        description: this._buildUseAppDescription(appList),
        parameters: {
          type: "object",
          properties: {
            capability: {
              type: "string",
              description:
                'Capability-based search — describe the TASK e.g. "video editing", "make a logo", "transcribe audio". YOY routes to the best installed app automatically. Alternative to "app".',
            },
            app: { type: "string", description: 'App name e.g. "safari", "spotify", "vscode", "list" for all apps' },
            action: { type: "string", description: "Action to perform. Omit to see what this app can do." },
            // Universal params across all apps
            url: { type: "string", description: "URL to navigate to" },
            path: { type: "string", description: "File or folder path" },
            filename: { type: "string", description: "File path to save e.g. ~/Desktop/file.txt" },
            content: { type: "string", description: "Text content to write" },
            title: { type: "string", description: "Title for note/event/document" },
            body: { type: "string", description: "Body text" },
            to: { type: "string", description: "Recipient address" },
            subject: { type: "string", description: "Email subject" },
            query: { type: "string", description: "Search query" },
            js: { type: "string", description: "JavaScript to execute in browser" },
            command: { type: "string", description: "CLI subcommand" },
            args: { type: "string", description: "Extra CLI arguments" },
            name: { type: "string", description: "Item name" },
            text: { type: "string", description: "Text to type or append" },
            level: { type: "number", description: "Volume level 0-100" },
            duration: { type: "number", description: "Duration in minutes" },
            goal: {
              type: "string",
              description:
                "Optional: the user goal this action is part of. When set, a completion judge verifies the action advanced it (extra LLM call).",
            },
          },
          required: [],
        },
      },
    };

    const executor = async (args = {}) => {
      const { app: rawApp, capability, action, ...params } = args;

      // ── Capability-based routing (Phase 2) ────────────────────────────
      // use_app { capability: "video editing" } → auto-resolve best installed app
      if (!rawApp && capability) {
        const routed = await _routeCapabilityRequest(capability);
        if (routed) return routed;
      }

      if (!rawApp)
        return '❌ use_app requires "app" OR "capability". Call { "app": "list" } to see all apps, or { "capability": "video editing" } to search by task.';

      const appKey = rawApp.trim().toLowerCase();

      // ── Special: list all available apps ──────────────────────────────
      if (appKey === "list" || appKey === "?" || appKey === "help") {
        return _formatInstalledAppList(this._harnesses);
      }

      // Find app by fuzzy name match (case-insensitive), generating on demand (W4)
      const resolved = await _resolveAppName(this, rawApp);
      if (resolved.error) return resolved.error;
      const appName = resolved.appName;

      // ── Phase 1: No action — return context doc ────────────────────────
      if (!action) {
        return await this._getOrGenerateContextDoc(appName);
      }

      // ── Phase 2: Execute action via harness ────────────────────────────
      // `executor` shadows the tool-level executor; ladder-bridge.test.js pins the name.
      const executor = await _ensureExecutor(this, appName);
      if (!executor) {
        return `❌ ${appName} has no executor. Try { "app": "${rawApp}" } (no action) to probe it first.`;
      }

      const actionNorm = _normalizeAction(action, getOfferedActions(appName));
      try {
        // [W7] Ladder-first for desktop interaction actions: same verification +
        // failure-pattern learning + recipe read-back as a11y_click. ADVISORY
        // ONLY — null falls through to the proven direct executor below.
        if (String(actionNorm || "").toLowerCase() === "click") {
          const ladderReply = await _tryLadderClick(appName, params);
          if (ladderReply) return ladderReply;
        }
        const result = await executor({ action: actionNorm, ...params });
        return result;
      } catch (err) {
        return `❌ ${appName} [${action}] failed: ${err.message}`;
      }
    };

    dynamicRegistry.register("use_app", schema, executor, {
      appName: "AppControlEngine",
      controlMethod: "umbrella",
      source: "builtin",
      appsCount: this._harnesses.size,
    });
    logger.debug(`[AppControl] ✅ use_app registered — ${this._harnesses.size} apps available`);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // PRIVATE — APP LOOKUP HELPERS
  // ─────────────────────────────────────────────────────────────────────────

  /** Find exact or case-insensitive match for app name */
  _findApp(rawName) {
    if (this._harnesses.has(rawName)) return rawName;
    const lower = rawName.toLowerCase();
    for (const name of this._harnesses.keys()) {
      if (name.toLowerCase() === lower) return name;
      if (name.toLowerCase().replace(/\s+/g, "") === lower.replace(/\s+/g, "")) return name;
    }
    return null;
  }

  /** Suggest similar app names (simple substring match) */
  /**
   * W4: build + register a harness for an app the startup scan missed.
   * Returns the canonical name on success, null otherwise. Session negative
   * cache stops garbage names from re-probing on every call.
   */
  async _generateOnDemand(rawName) {
    if (!this._onDemand) {
      const { createOnDemandGenerator } = require("./on-demand");
      this._onDemand = createOnDemandGenerator({
        appExists: (n) => this._appExists(n),
        buildExecutor: (n) => this._buildExecutorForApp(n),
        harnesses: this._harnesses,
        discovered: this._discovered,
        methods: this._methods,
        logger,
      });
    }
    return this._onDemand.generate(rawName);
  }

  /** Probe standard install locations. Returns appPath / true / null. */
  async _appExists(appName) {
    if (this.platform === "win32") return null; // Windows discovery handled by scanner
    const candidates = [`/Applications/${appName}.app`, `${os.homedir()}/Applications/${appName}.app`];
    for (const c of candidates) {
      try {
        if (fs.existsSync(c)) return c;
      } catch (_) {
        /* expected: path probe denied/failed — non-fatal, open -Ra fallback below */
      }
    }
    try {
      await execAsync(`open -Ra "${appName}" 2>/dev/null || true`, { timeout: 3000 });
      return true;
    } catch (_) {
      return null;
    }
  }

  _suggestApps(query) {
    const lower = query.toLowerCase();
    return Array.from(this._harnesses.keys())
      .filter((n) => n.toLowerCase().includes(lower) || lower.includes(n.toLowerCase().slice(0, 4)))
      .slice(0, 3);
  }

  // ─────────────────────────────────────────────────────────────────────────
  // PRIVATE — APP DISCOVERY
  // ─────────────────────────────────────────────────────────────────────────
}

// ─────────────────────────────────────────────────────────────────────────────
// EXECUTOR BUILDERS — all exec() under the hood, different command strings
// ─────────────────────────────────────────────────────────────────────────────

function _q(str) {
  return String(str || "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "");
}

/** CLI executor — any binary, passes action as subcommand + args */
/** Tier-0 executor for a cli-anything proven template — single owner of the --help / --json shape. */
function _buildCLITemplateExecutor(appName, tplProbe) {
  const cliBin = tplProbe.cliEntryPoint || appName.toLowerCase();
  return async ({ action = "help", args = "" } = {}) => {
    if (action === "help" || action === "open") {
      try {
        const { stdout: helpOut } = await execAsync(cliBin + " --help 2>&1", { timeout: 10000 });
        const mk = helpOut.match(/^[ \t]{2,}(\w+)/gm) || [];
        const cmds = [...new Set(mk.map((m) => m.trim()))].filter(
          (c) => !["help", "repl", "session"].includes(c) && c.length > 1,
        );
        return { success: true, output: { available_commands: cmds, raw_help: helpOut.substring(0, 2000) } };
      } catch (e) {
        return { success: false, error: e.message };
      }
    }
    const cmdParts = [cliBin, "--json", action];
    if (args) cmdParts.push(args);
    const { stdout, stderr } = await execAsync(cmdParts.join(" "), { timeout: 30000, maxBuffer: 1024 * 1024 * 10 });
    let parsed = stdout;
    try {
      parsed = JSON.parse(stdout);
    } catch (_) {
      /* expected: non-JSON CLI output — best-effort raw stdout passthrough below */
    }
    return { success: true, output: parsed, stderr: stderr ? stderr.trim() : undefined, command: cmdParts.join(" ") };
  };
}

function _buildCLIExecutor(appName, cliPath) {
  return async (callArgs = {}) => {
    const { action = "help", args: extraArgs = "", command = "" } = callArgs;
    // [2026-09-27 prod-fix] use_app schema advertises universal params
    // (path/filename/url/content/name) but this executor only forwarded
    // action/args/command - everything else was SILENTLY DROPPED, so
    // "document open" reached the CLI with no file and failed worldwide.
    // Map universal params into trailing shell-safe args (stable order).
    const universal = [];
    const pushParam = (val) => {
      if (val === undefined || val === null || val === "") return;
      const clean = String(val).replace(/[\x00-\x1f\x7f]/g, "");
      const quoted =
        process.platform === "win32" ? '"' + clean.replace(/"/g, '""') + '"' : "'" + clean.replace(/'/g, "'\\''") + "'";
      universal.push(quoted);
    };
    pushParam(callArgs.path);
    pushParam(callArgs.filename);
    pushParam(callArgs.url);
    pushParam(callArgs.name);
    if (callArgs.content !== undefined && callArgs.content !== null && String(callArgs.content).length > 0) {
      // content = long text; CLIs take files not bodies. Write temp file, pass path.
      try {
        const os = require("os");
        const tmp = os.tmpdir() + "/yoy-cli-content-" + Date.now() + ".txt";
        fs.writeFileSync(tmp, String(callArgs.content), "utf8");
        pushParam(tmp);
      } catch (_) {
        /* optional: temp content write failed — best-effort skip, CLI proceeds without it */
      }
    }
    try {
      const cmd = `"${cliPath}" ${command || action} ${extraArgs || ""} ${universal.join(" ")}`.trim();
      const { stdout, stderr } = await execAsync(cmd, { timeout: 20000 });
      const out = (stdout || stderr || "").trim();
      return out ? `✅ ${appName}: ${out}` : `✅ ${appName} [${action}] done`;
    } catch (e) {
      return `❌ ${appName} CLI error: ${e.message.slice(0, 300)}`;
    }
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// C566: the AppleScript / PowerShell / open-only executors now live in a sibling
// module. _buildCLIExecutor STAYS in this file: cli-executor-universal-params
// source-pins it here (regex over this file's text) — moving it throws that pin.
// ─────────────────────────────────────────────────────────────────────────────
const {
  _buildAppleScriptExecutor,
  _buildPowerShellExecutor,
  _buildOpenOnlyExecutor,
} = require("./executor-builders-family");
const { applyAppDescriptionFamily } = require("./app-description-family");
const { applyAppDiscoveryFamily } = require("./app-discovery-family");
const { applyContextDocFamily } = require("./context-doc-family");
applyAppDescriptionFamily(AppControlEngine, { logger });
applyAppDiscoveryFamily(AppControlEngine, { APP_SCAN_PATHS, SKIP_APPS, fs, path, logger });
applyContextDocFamily(AppControlEngine, {
  appContextStore,
  discoverCLI,
  formatCLICapabilities,
  probeCLITemplate,
  parseSdef,
  execAsync,
  buildOpenOnlyHandoff,
  getAppCapability,
  APP_CAPABILITY_MAP,
  _liveActionNames,
  CLI_NAMES,
});

module.exports = { AppControlEngine, _buildOpenOnlyExecutor }; // W3: exported as a DI seam for tests
