/**
 * MCPManager — Model Context Protocol Client Manager
 *
 * Manages MCP server connections, tool discovery, and execution.
 * MCP servers are external processes that expose tools, resources, and prompts
 * via the standard JSON-RPC protocol (spec version 2025-11-25).
 *
 * Architecture:
 *   MCPManager (this file)
 *     → spawns MCP Server processes (stdio + Streamable HTTP transport)
 *     → discovers tools via tools/list
 *     → registers tools in DynamicToolRegistry
 *     → routes tool calls through permission gate
 *
 * Security:
 *   - Servers run in isolated child processes
 *   - Each server declares permissions in manifest
 *   - User approves permissions at install time
 *   - Tool execution is sandboxed per permission scope
 */

const { spawn, execSync } = require("child_process");
const http = require("http");
const boundaryFs = require("../runtime/util/boundary-fs");
const path = require("path");
const { getPath } = require("../runtime/paths");
const os = require("os");
const EventEmitter = require("events");
const logger = require("../runtime/logger.js");
const { MountManager } = require("./mcp-mount");
const { extractSchema } = require("./jsdoc-schema-extractor");
const { sanitizeChildEnv } = require("./mcp-child-env");

// [GapClose P0b G4 2026-12-01] MCP initialize instructions capture — bounded.
// The initialize result's `instructions` field is server-author usage guidance
// the spec expects the client to surface (OpenManus app/tool/mcp.py:127-128).
// 2000 chars/server keeps a chatty server from bloating every prompt turn.
const SERVER_INSTRUCTIONS_MAX_CHARS = 2000;
function _boundServerInstructions(initResult) {
  const raw = initResult && typeof initResult.instructions === "string" ? initResult.instructions : "";
  const text = raw.trim();
  if (!text) return null;
  if (text.length <= SERVER_INSTRUCTIONS_MAX_CHARS) return text;
  return `${text.slice(0, SERVER_INSTRUCTIONS_MAX_CHARS)} … [instructions truncated at ${SERVER_INSTRUCTIONS_MAX_CHARS} chars]`;
}

// Single owner for swallowed MCP failures: site tag + bounded 200-char trail, never throws.
function noteSwallowed(site, e) {
  const detail = e ? String((e && e.message) || e).slice(0, 200) : "";
  logger.debug(`[MCP] swallowed ${site}${detail ? ": " + detail : ""}`);
}

// ── [T2 fs-owner sweep 2026-11-16] Single-owner wrappers ────────────────
// security/detect-non-literal-fs-filename stays ON for src/mcp/** (config
// allowlist — this dir faces external input), and 13 warnings lived here
// with zero provenance. Every fs call in this file now goes through ONE of
// the wrappers below; each names its path class so no reader ever
// re-derives path safety per site (speech-tools #3163 / dci-index #3170 /
// mission-store #3184 idiom).
// Raw fs is gone from this file (debt 2026-11-17): the wrappers below
// delegate to boundaryFs, the tree's single fs owner, so no inline mute
// is needed here anymore.
//
// APP-OWNED (class a): instanceDataRoot (options.dataRoot | YOY_BUILD_CONFIG
//   dataRoot | getDataDir()) and os.homedir() shared/legacy config paths —
//   the app computes every byte of these paths; no tool/model input reaches
//   them.
// SHELL PROBE PATH (class b, read-only): _EXTRA_PATHS literals + zsh probe
//   output — probing any named dir IS the product intent (spawn PATH
//   discovery). existsSync only, NUL-rejected (#3092 spirit: existsSync
//   returns false for such paths anyway, so the guard is observable-noop).
function _fsExistsApp(p) {
  return boundaryFs.exists(p);
}
function _fsReadApp(p, enc) {
  return boundaryFs.read(p, enc);
}
function _fsMkdirApp(p) {
  boundaryFs.mkdirp(p);
}
function _fsWriteApp(p, data, enc) {
  boundaryFs.write(p, data, enc);
}
function _fsCopyApp(from, to) {
  boundaryFs.copy(from, to);
}
function _fsExistsProbe(p) {
  if (typeof p !== "string" || p.includes("\0")) return false; // NUL truncates paths in native code (#3092); existsSync would return false anyway
  return boundaryFs.exists(p);
}
// ── end fs-owner block ──────────────────────────────────────────────────

// Single owner for child teardown (boot-failure path + stopServer both hand-copied it).
function _killChild(server, signal) {
  if (!server.process) return;
  try {
    server.process.kill(signal);
  } catch {
    /* cleanup — kill on already-dead process, safe to ignore */ noteSwallowed("child-kill");
  }
  server.process = null;
}
// Both PATH sources (static list + zsh probe) push identically.
function _pushExisting(list, extraDirs, currentPath) {
  for (const p of list) {
    if (!currentPath.includes(p) && _fsExistsProbe(p)) extraDirs.push(p);
  }
}

// ── PATH Resolution for macOS Electron GUI ────────────────────────────
// macOS GUI apps don't inherit the user's shell PATH (no /opt/homebrew/bin).
// This causes spawn("npx", ...) to fail with ENOENT.
const _EXTRA_PATHS = ["/opt/homebrew/bin", "/usr/local/bin"];

function _getEnhancedPath() {
  const currentPath = process.env.PATH || "";
  const extraDirs = [];
  _pushExisting(_EXTRA_PATHS, extraDirs, currentPath);
  // Also try to get shell PATH via execSync (best effort)
  // ⚠️ macOS-only: /bin/zsh does not exist on Windows
  if (process.platform === "darwin") {
    try {
      const shellPath = execSync("echo $PATH", {
        shell: "/bin/zsh",
        env: { ...sanitizeChildEnv(process.env), PATH: "/usr/bin:/bin" },
      })
        .toString()
        .trim();
      _pushExisting(shellPath.split(":"), extraDirs, currentPath);
    } catch {
      /* optional — zsh PATH probe is best-effort; fallback = current PATH below, safe to ignore */ noteSwallowed(
        "zsh-path-probe",
      );
    }
  }
  return [...extraDirs, currentPath].join(path.delimiter);
}

const ENHANCED_PATH = _getEnhancedPath();
logger.info(`[MCP] Enhanced PATH: ${ENHANCED_PATH.substring(0, 120)}...`);

class MCPManager extends EventEmitter {
  constructor(options = {}) {
    super();
    this.projectRoot = options.projectRoot || process.cwd();

    // ── Instance-aware paths (HQ builds get their own MCP config) ──────
    // HQ instances (Brian, David, Eric) pass their dataRoot so each gets
    // a separate mcp-servers.json. Non-HQ (standard app) uses the shared path.
    //
    // Priority: options.dataRoot → env YOY_BUILD_CONFIG dataRoot → shared fallback
    const { app } = require("electron");
    const instanceDataRoot =
      options.dataRoot ||
      (process.env.YOY_BUILD_CONFIG
        ? (() => {
            try {
              const cfg = JSON.parse(String(_fsReadApp(process.env.YOY_BUILD_CONFIG, "utf8")).replace(/^\uFEFF/, ""));
              let dr = cfg.dataRoot || "";
              if (dr.startsWith("~")) dr = path.join(os.homedir(), dr.slice(1));
              return dr;
            } catch {
              return "";
            }
          })()
        : "") ||
      "";

    if (instanceDataRoot) {
      // HQ instance — per-instance MCP config
      this.extensionsDir = path.join(instanceDataRoot, "Extensions");
      this.configPath = path.join(instanceDataRoot, "config", "mcp-servers.json");
      // Ensure dirs exist
      _fsMkdirApp(path.dirname(this.configPath));
      // Migrate: copy shared config on first run if instance config doesn't exist
      const sharedConfig = path.join(os.homedir(), "YOY", "config", "mcp-servers.json");
      if (!_fsExistsApp(this.configPath) && _fsExistsApp(sharedConfig)) {
        _fsCopyApp(sharedConfig, this.configPath);
        logger.info(`[MCP] First run — copied shared config to instance: ${this.configPath}`);
      }
      logger.info(`[MCP] Instance config: ${this.configPath}`);
    } else {
      // Standard app — canonical data-dir config (encryption-safe)
      const { getDataDir } = require("../runtime/paths");
      const dataDir = getDataDir();
      this.extensionsDir = getPath("mcpExtensions", dataDir);
      this.configPath = path.join(getPath("mcpConfig", dataDir), "mcp-servers.json");
      // Legacy compat: if old ~/YOY/config exists and new doesn't, migrate once
      const legacyConfig = path.join(os.homedir(), "YOY", "config", "mcp-servers.json");
      try {
        if (!_fsExistsApp(this.configPath) && _fsExistsApp(legacyConfig)) {
          _fsMkdirApp(path.dirname(this.configPath));
          _fsCopyApp(legacyConfig, this.configPath);
          logger.info(`[MCP] Migrated legacy config → ${this.configPath}`);
        }
      } catch (_) {
        /* optional — legacy config one-time migration is best-effort, safe to ignore */ noteSwallowed(
          "legacy-config-migrate",
          _,
        );
      }
    }
    this.servers = new Map(); // serverId → { process, tools, status, config }
    this.toolToServer = new Map(); // toolName → { serverId, originalName } (collision-aware)
    this._requestId = 0;
    this._pendingRequests = new Map();
    this._initialized = false;

    // ── Mount System (FastMCP-inspired server/skill composition) ──────
    this._mountManager = new MountManager(this);
  }

  // ─── Lifecycle ───────────────────────────────────────────────────────

  async initialize() {
    // Ensure extensions directory exists
    _fsMkdirApp(this.extensionsDir);
    _fsMkdirApp(path.dirname(this.configPath));

    // Load saved server configs
    const configs = this._loadServerConfigs();

    // Deduplicate servers with same command + args
    const seen = new Map();
    const dedupedIds = [];
    for (const [id, config] of Object.entries(configs)) {
      const key = `${config.command}|${JSON.stringify(config.args || [])}`;
      if (seen.has(key)) {
        dedupedIds.push(id);
      } else {
        seen.set(key, id);
      }
    }
    if (dedupedIds.length > 0) {
      logger.debug(`[MCP] Removing ${dedupedIds.length} duplicate server(s): ${dedupedIds.join(", ")}`);
      for (const id of dedupedIds) delete configs[id];
      this._saveServerConfigs(configs);
    }

    // ── Lazy-load: register servers, auto-start only if explicitly requested ──
    // Default: servers start on first tool call (saves ~500 MB RAM at idle).
    // Override: config.autoStart === true starts immediately at boot.
    // Tools are always discoverable via config — Skill Catalog shows them.
    const autoStartIds = [];
    for (const [id, config] of Object.entries(configs)) {
      if (config.enabled === false) continue;

      // Skip servers with placeholder credentials
      const hasEmptyCredentials = Object.values(config.env || {}).some((v) => !v || v.trim() === "");
      const needsOAuth = (config.command || "").includes("gdrive") || (config.command || "").includes("google");
      if (hasEmptyCredentials && needsOAuth) {
        logger.debug(`[MCP] Skipping "${id}" — credentials not configured`);
        continue;
      }

      // Register server config (for tool discovery).
      // autoStart defaults to true (enabled servers start at boot). Set autoStart: false for lazy mode.
      // NOTE: autoStart servers are registered with status "lazy" so _ensureServerRunning()
      // actually calls startServer() (the "starting" status would just wait 15s and time out
      // because nothing spawns the process — P0 boot bug fixed here).
      const shouldAutoStart = config.autoStart !== false;
      this.servers.set(id, {
        id,
        config,
        process: null,
        tools: [],
        resources: [],
        prompts: [],
        status: "lazy", // autoStart boots via lazy path → startServer() actually spawns (both paths identical)
        error: null,
        startedAt: null,
      });
      if (shouldAutoStart) {
        logger.debug(`[MCP] Registered "${id}" (autoStart — starting now)`);
        autoStartIds.push(id);
      } else {
        logger.debug(`[MCP] Registered "${id}" (lazy — starts on first tool call)`);
      }
    }

    // Boot auto-start servers (keep the app responsive, don't block)
    // PARALLEL boot: all servers start simultaneously. A hung server burns only
    // its own timeout, never the whole fleet (was: serialized for-await — 5 npx
    // hangs × 30s = 2.5 min of MCP churn starving chatroom boot).
    if (autoStartIds.length > 0) {
      logger.info(`[MCP] Starting ${autoStartIds.length} auto-start server(s) in parallel...`);
      setImmediate(async () => {
        // Rejection guard: async timer/immediate callbacks must never leak a
        // rejection into the main process (unhandledRejection = crash class).
        try {
          const results = await Promise.allSettled(autoStartIds.map((id) => this.startServer(id)));
          const failed = results.filter((r) => r.status === "rejected").length;
          if (failed > 0)
            logger.warn(
              `[MCP] Boot: ${failed}/${autoStartIds.length} server(s) failed (killed, will lazy-retry on use)`,
            );
        } catch (e) {
          logger.warn("[MCP] Boot auto-start batch failed: " + ((e && e.message) || e));
        }
      });
    }

    this._initialized = true;
    this.emit("initialized");
    logger.info(`[MCP] Initialized — ${this.servers.size} server(s) registered`);
    return this;
  }

  // ─── Tool Discovery ──────────────────────────────────────────────────

  async getAllTools() {
    const tools = [];
    for (const [id, server] of this.servers) {
      if (server.status === "connected") {
        tools.push(...server.tools.map((t) => ({ ...t, serverId: id })));
      }
    }
    return tools;
  }

  // [GapClose P0b G4 2026-12-01] Server instructions for system-prompt injection
  // (null-safe, connected servers only — same filter as getAllTools).
  getServerInstructions() {
    const parts = [];
    for (const [id, server] of this.servers) {
      if (server.status === "connected" && server.instructions) {
        parts.push({ serverId: id, instructions: server.instructions });
      }
    }
    return parts;
  }

  // ─── Server Management ───────────────────────────────────────────────

  async startServer(serverId) {
    const server = this.servers.get(serverId);
    if (!server) throw new Error(`Server "${serverId}" not found`);
    if (server.status === "connected" || server.status === "starting") return;

    server.status = "starting";
    const config = server.config;

    // ── HTTP / Streamable HTTP transport servers (no child process) ──
    // e.g. OpenSEO cloud MCP: { url: "https://app.openseo.so/mcp", headers: {...} }
    if (config.transport === "http" || config.url) {
      try {
        await this.connectHTTP(serverId, config);
        return;
      } catch (err) {
        server.status = "error";
        server.error = err.message;
        throw err;
      }
    }

    try {
      // Deny-by-default: parent secrets never cross the MCP child boundary.
      // Merge order: sanitize(parent env) → ENHANCED_PATH → config.env last
      // (a server that genuinely needs a key declares it in its own config env).
      const env = { ...sanitizeChildEnv(process.env), PATH: ENHANCED_PATH, ...(config.env || {}) };
      const cmd = config.command;
      const args = config.args || [];

      // Use shell:true for npx/node commands so PATH resolution works
      const useShell = cmd === "npx" || cmd === "node" || cmd === "npm";

      // Node joins argv into a single command line when shell:true, and cmd.exe then
      // re-splits it. Quote args that contain whitespace/metachars so a path like
      // "C:\\Program Files\\x" survives instead of becoming 5 argv elements.
      const spawnArgs = useShell ? quoteArgsForShell(args) : args;
      const child = spawn(cmd, spawnArgs, {
        cwd: this.extensionsDir,
        env,
        shell: useShell,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true, // win-review MCP-01: shell:true spawns via cmd.exe — hide console window
      });

      server.process = child;
      server.startedAt = Date.now();

      // Handle stdout (JSON-RPC messages)
      let buffer = "";
      child.stdout.on("data", (data) => {
        buffer += data.toString();
        const lines = buffer.split("\n");
        buffer = lines.pop(); // Keep incomplete line
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const msg = JSON.parse(line);
            this._handleMessage(serverId, msg);
          } catch {
            logger.debug(`[MCP] Non-JSON stdout from "${serverId}": ${line.substring(0, 100)}`);
          }
        }
      });

      child.stderr.on("data", (data) => {
        logger.debug(`[MCP] "${serverId}" stderr: ${data.toString().substring(0, 200)}`);
      });

      child.on("exit", (code) => {
        logger.info(`[MCP] "${serverId}" exited with code ${code}`);
        server.status = "stopped";
        server.process = null;
        // Fail in-flight calls now — a dead child will never answer them, and the
        // caller should not have to burn its full timeout to find that out.
        this._rejectPendingFor(serverId, `MCP server "${serverId}" exited before responding (code ${code})`);
        this.emit("server-stopped", { serverId, code });
      });

      child.on("error", (err) => {
        logger.error(`[MCP] "${serverId}" error: ${err.message}`);
        server.status = "error";
        server.error = err.message;
        this._rejectPendingFor(serverId, `MCP server "${serverId}" failed before responding: ${err.message}`);
        this.emit("server-error", { serverId, error: err.message });
      });

      // Initialize handshake — 30s budget. A cold `npx -y <pkg>` at boot can
      // take >12s on a busy machine (2026-12-19: context7 timed out on every
      // boot at 12000ms — measured ~1.6s standalone, so 12s was pure start-up
      // contention with the parallel sibling npx servers). Boot is parallel, so
      // a slow server only burns its own budget. Tool calls keep the 30s default.
      const initResult = await this._sendRequest(
        serverId,
        {
          jsonrpc: "2.0",
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "yoy", version: "1.0.0" },
          },
        },
        30000,
      );

      // Discover tools
      const toolsResult = await this._sendRequest(
        serverId,
        {
          jsonrpc: "2.0",
          method: "tools/list",
          params: {},
        },
        30000,
      );

      // [GapClose P0b G4 2026-12-01] capture server instructions (stdio transport)
      server.instructions = _boundServerInstructions(initResult);

      server.tools = toolsResult.tools || [];
      server.status = "connected";
      server.error = null; // a later successful start clears the previous failure

      // Register tools (collision-aware: bare name + prefixed alias on clash)
      for (const tool of server.tools) {
        this._registerToolName(tool.name, serverId);
      }

      this._saveServerConfigs(this._loadServerConfigs());
      this.emit("server-connected", { serverId, toolCount: server.tools.length });
      logger.info(`[MCP] "${serverId}" connected — ${server.tools.length} tool(s)`);
    } catch (err) {
      server.status = "error";
      server.error = err.message;
      // Kill on failure — else hung npx/node orphans leak (~150MB each, 9 measured).
      _killChild(server, "SIGKILL");
      throw err;
    }
  }

  async stopServer(serverId) {
    const server = this.servers.get(serverId);
    if (!server) return;

    // Remove tool mappings (bare names + prefixed aliases)
    for (const tool of server.tools) {
      this.toolToServer.delete(tool.name);
      this.toolToServer.delete(`${serverId}__${tool.name}`);
    }

    _killChild(server);
    server.status = "stopped";
    server.tools = [];
    server.instructions = null; // [GapClose P0b G4] cleanup parity — stopped server guidance must leave the prompt
    this.emit("server-stopped", { serverId });
  }

  /**
   * Stop EVERY server. This is the quit/crash-path counterpart of stopServer().
   *
   * Why it exists (2026-12-10, ledger row 1489 / dock-tray-quit): the shutdown
   * orchestrator has always guarded the MCP branch with `if (mcp && mcp.stopAll)`,
   * but this class only ever had stopServer(id) — so the branch was dead code and
   * no MCP child was ever killed on quit. Electron only exits once the event loop
   * drains, and each un-reaped `npm exec` child plus its stdio pipes keeps it from
   * draining: a native App Menu Quit ran the whole before-quit handler, wrote
   * .clean-exit, saved history, and then the process sat alive forever.
   *
   * Fall-open ON PURPOSE: quit is a fall-open path and the caller does not await
   * this. One server failing to die must not spare the others.
   * Each server is torn down through the same two owners stopServer() uses
   * (_killChild + the tool-map delete), so the two paths cannot drift.
   * The kills run synchronously; it returns a resolved Promise only because the
   * orchestrator's call site chains `.catch()` onto the result.
   */
  stopAll() {
    for (const [serverId, server] of this.servers) {
      try {
        if (!server?.process) continue;
        for (const tool of server.tools || []) {
          this.toolToServer.delete(tool.name);
          this.toolToServer.delete(`${serverId}__${tool.name}`);
        }
        _killChild(server);
        server.status = "stopped";
        server.tools = [];
        server.instructions = null;
        this.emit("server-stopped", { serverId });
      } catch {
        /* cleanup — quit is fall-open: one stuck server must not spare the rest */ noteSwallowed("stop-all");
      }
    }
    return Promise.resolve();
  }
  // ─── JSON-RPC Transport ──────────────────────────────────────────────

  _handleMessage(serverId, msg) {
    if (msg.id && this._pendingRequests.has(msg.id)) {
      if (msg.error) this._settle(msg.id, "reject", new Error(msg.error.message || "MCP error"));
      else this._settle(msg.id, "resolve", msg.result);
    }
  }

  /**
   * settle-once — the ONLY way a pending JSON-RPC request may be completed.
   *
   * Response, error, timeout and child-death all funnel through here so the
   * watchdog timer is cleared BEFORE the promise settles. Without it, a request
   * answered in 1ms still left a live referenced timer for the rest of its
   * timeout: measured one answered request held the Node event loop open for the
   * full 12000ms, and MCP tool calls leaked one timer each. The map entry is
   * deleted first, so a late or duplicate message for the same id is a no-op
   * instead of a second settle.
   */
  _settle(id, kind, value) {
    const entry = this._pendingRequests.get(id);
    if (!entry) return false; // already settled — timeout or response won the race
    this._pendingRequests.delete(id);
    if (entry.timeout) clearTimeout(entry.timeout);
    if (kind === "reject") entry.reject(value);
    else entry.resolve(value);
    return true;
  }

  /**
   * Fail every in-flight request owned by one server, immediately.
   * A dead child can never answer, yet callers used to wait out the full timeout
   * (30s by default) before learning the server was gone.
   */
  _rejectPendingFor(serverId, reason) {
    for (const [id, entry] of [...this._pendingRequests]) {
      if (entry.serverId !== serverId) continue;
      this._settle(id, "reject", new Error(reason));
    }
  }

  _sendRequest(serverId, request, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const server = this.servers.get(serverId);
      if (!server?.process) {
        return reject(new Error(`Server "${serverId}" not running`));
      }

      const id = this._nextId();
      request.id = id;

      const timeout = setTimeout(() => {
        this._settle(id, "reject", new Error(`MCP request timeout (${serverId})`));
      }, timeoutMs);
      // A watchdog must never outlive the work it guards: an unref'd timer cannot
      // hold the event loop open on shutdown even if a caller forgets to settle.
      if (typeof timeout.unref === "function") timeout.unref();

      this._pendingRequests.set(id, { resolve, reject, timeout, serverId });
      try {
        server.process.stdin.write(JSON.stringify(request) + "\n");
      } catch (err) {
        // expected: stdin already closed — server died between the liveness check and the
        // write. Settle now instead of leaking the entry until the timer fires.
        this._settle(id, "reject", new Error(`MCP write failed (${serverId}): ${err.message}`));
      }
    });
  }

  _nextId() {
    return ++this._requestId;
  }

  // ─── Config Persistence ─────────────────────────────────────────────

  _loadServerConfigs() {
    try {
      if (_fsExistsApp(this.configPath)) {
        return JSON.parse(_fsReadApp(this.configPath, "utf8"));
      }
    } catch (err) {
      logger.error(`[MCP] Failed to load config: ${err.message}`);
    }
    return {};
  }

  _saveServerConfigs(configs) {
    try {
      _fsWriteApp(this.configPath, JSON.stringify(configs, null, 2), "utf8");
    } catch (err) {
      logger.error(`[MCP] Failed to save config: ${err.message}`);
    }
  }

  // ─── Streamable HTTP Transport ───────────────────────────────────────

  async connectHTTP(serverId, config) {
    const server = this.servers.get(serverId);
    if (!server) throw new Error(`Server "${serverId}" not found`);

    server.status = "connecting";
    server.config = config;

    try {
      const url = config.url || `http://localhost:${config.port || 3000}`;
      const authHeaders = config.headers || {};
      const initResult = await this._httpRequest(
        url,
        {
          jsonrpc: "2.0",
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "yoy", version: "1.0.0" },
          },
        },
        authHeaders,
      );

      // Spec: client MUST send notifications/initialized before any other request
      await this._httpRequest(
        url,
        {
          jsonrpc: "2.0",
          method: "notifications/initialized",
        },
        authHeaders,
      ).catch((e) => noteSwallowed("notifications/initialized", e));

      const toolsResult = await this._httpRequest(
        url,
        {
          jsonrpc: "2.0",
          method: "tools/list",
          params: {},
        },
        authHeaders,
      );

      // [GapClose P0b G4 2026-12-01] capture server instructions (HTTP transport)
      server.instructions = _boundServerInstructions(initResult);
      server.tools = toolsResult.tools || [];
      server.status = "connected";
      server.url = url;

      for (const tool of server.tools) {
        this._registerToolName(tool.name, serverId);
      }

      this.emit("server-connected", { serverId, toolCount: server.tools.length });
      logger.info(`[MCP] HTTP "${serverId}" connected — ${server.tools.length} tool(s)`);
    } catch (err) {
      server.status = "error";
      server.error = err.message;
      throw err;
    }
  }

  // MCP Streamable HTTP often replies with SSE framing:
  //   event: message\ndata: {"jsonrpc":"2.0",...}
  // Extract every data: line, return the first JSON object that parses.
  _extractMcpJson(raw) {
    const trimmed = (raw || "").trim();
    if (trimmed.startsWith("{")) {
      // Pure JSON response — some servers do this when Accept doesn't include SSE
      return trimmed;
    }
    // SSE framing — collect data: lines
    const dataLines = [];
    for (const line of trimmed.split(/\r?\n/)) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trim());
      }
    }
    for (const candidate of dataLines) {
      if (!candidate) continue;
      try {
        JSON.parse(candidate); // validate
        return candidate;
      } catch (_) {
        /* expected — candidate line is not JSON; optional probe, keep looking */ noteSwallowed("sse-candidate", _);
      }
    }
    // Nothing parseable — return original so caller's JSON.parse gives the error
    return trimmed;
  }

  // MCP Streamable HTTP sessions (Mcp-Session-Id) keyed by server URL —
  // spec requires the session id returned by initialize to ride on every
  // subsequent request to the same endpoint.
  _httpSessions = new Map();
  _httpReqId = 0;

  async _httpRequest(url, body, headers = {}) {
    // Spec (2025-03-26 / 2025-11-25): clients MUST accept both content types
    const sessionHeaders = { Accept: "application/json, text/event-stream" };
    const sid = this._httpSessions.get(url);
    if (sid) sessionHeaders["Mcp-Session-Id"] = sid;

    // JSON-RPC 2.0: a message WITHOUT "id" is a NOTIFICATION (no response owed).
    // Real requests (initialize / tools/list / tools/call) MUST carry a unique id —
    // strict servers (e.g. CoinGecko) 202 + empty-body requests that lack one,
    // so initialize is swallowed, no session is issued, and tools/list dies with
    // "Bad Request: Server not initialized". Auto-stamp ids on true requests;
    // notifications/initialized stays a notification per spec.
    if (body.id === undefined && !String(body.method || "").startsWith("notifications/")) {
      body = { ...body, id: ++this._httpReqId };
    }

    return new Promise((resolve, reject) => {
      const data = JSON.stringify(body);
      const isHttps = url.startsWith("https://");
      const transport = isHttps ? require("https") : http;
      const req = transport.request(
        url,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(data),
            ...sessionHeaders,
            ...headers,
          },
        },
        (res) => {
          // Capture session id issued by the server (initialize response)
          const issuedSid = res.headers["mcp-session-id"];
          if (issuedSid) this._httpSessions.set(url, issuedSid);

          let responseData = "";
          res.on("data", (chunk) => (responseData += chunk));
          res.on("end", () => {
            // 202 Accepted = notification ack, empty body is valid — resolve null.
            if (res.statusCode === 202 || !responseData.trim()) {
              resolve(null);
              return;
            }
            try {
              const msg = JSON.parse(this._extractMcpJson(responseData));
              if (msg.error) reject(new Error(msg.error.message || "HTTP MCP error"));
              else resolve(msg.result);
            } catch (err) {
              if (res.statusCode === 401) reject(new Error(`HTTP MCP auth failed (401) — check API key for ${url}`));
              else reject(new Error(`Invalid JSON response: ${responseData.substring(0, 100)}`));
            }
          });
        },
      );
      req.on("error", reject);
      req.setTimeout(30000, () => req.destroy(new Error(`HTTP request timeout (${url})`)));
      req.write(data);
      req.end();
    });
  }
}

// ─── Execution/Routing methods (AME u235 — lifted to mcp-execution-methods.js) ───
const { applyExecutionMethods } = require("./mcp-execution-methods");
applyExecutionMethods(MCPManager.prototype);

// ─── Singleton ────────────────────────────────────────────────────────

let _instance = null;

function getMCPManager(options) {
  if (!_instance) {
    _instance = new MCPManager(options);
  }
  return _instance;
}

// ─── Catalog (single source of truth — see mcp-catalog.js) ────────────

function getCatalog() {
  const { MCP_CATALOG } = require("./mcp-catalog");
  return MCP_CATALOG;
}

module.exports = { MCPManager, getCatalog };

// Quote argv elements for cmd.exe, which re-parses the joined command line that
// Node's child_process builds when shell:true. Without this, any argument containing
// whitespace is split (e.g. an MCP server arg that is a Windows path with a space).
// Residual, documented limitation: cmd.exe still expands %VAR% even inside quotes.
function quoteArgsForShell(args) {
  if (process.platform !== "win32") return args;
  return args.map((a) => {
    if (typeof a !== "string") return a;
    if (!/[\s"&|<>^()]/.test(a)) return a;
    return `"${a.replace(/"/g, '\\"')}"`;
  });
}
