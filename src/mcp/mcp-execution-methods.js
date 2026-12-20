/**
 * mcp-execution-methods.js — AME u235
 * Byte-verbatim lifted from mcp-manager.js (zone L582-914 of origin/main 23d9fa9e0).
 * Methods: _callToolOnServer, _ensureServerRunning, addServer, removeServer,
 * _normalizeToolSchema, getTool, callTool, getToolSchemasForLLM, executeTool,
 * _registerToolName, getAllServers, getServerStatus, shutdown, mount, unmount,
 * getMounted, resolveTool, callToolResolved.
 * Class-mixin: zone pasted as class body (indent identical), applied onto
 * MCPManager.prototype by mcp-manager.js at load time. All state via this.*.
 */
const logger = require("../runtime/logger.js");
const { extractSchema } = require("./jsdoc-schema-extractor");

class MCPExecutionMethods {
  // ─── Tool Execution ──────────────────────────────────────────────────

  async _callToolOnServer(serverId, toolName, args) {
    const server = this.servers.get(serverId);
    if (!server || server.status !== "connected") {
      await this._ensureServerRunning(serverId);
    }

    if (server.config.transport === "http" || server.url) {
      const authHeaders = server.config.headers || {};
      return this._httpRequest(
        server.url,
        {
          jsonrpc: "2.0",
          method: "tools/call",
          params: { name: toolName, arguments: args },
        },
        authHeaders,
      );
    }

    return this._sendRequest(serverId, {
      jsonrpc: "2.0",
      method: "tools/call",
      params: { name: toolName, arguments: args },
    });
  }

  async _ensureServerRunning(serverId) {
    const server = this.servers.get(serverId);
    if (!server) throw new Error(`Server "${serverId}" not found`);
    if (server.status === "connected") return;
    if (server.status === "starting") {
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`Timeout waiting for "${serverId}"`)), 15000);
        const onConnect = ({ serverId: id }) => {
          if (id === serverId) {
            clearTimeout(timeout);
            this.off("server-connected", onConnect);
            resolve();
          }
        };
        this.on("server-connected", onConnect);
      });
      return;
    }
    await this.startServer(serverId);
  }

  // ─── Add/Remove Servers ──────────────────────────────────────────────

  async addServer(serverId, config) {
    if (this.servers.has(serverId)) {
      throw new Error(`Server "${serverId}" already exists`);
    }

    const existingConfigs = this._loadServerConfigs();
    existingConfigs[serverId] = config;
    this._saveServerConfigs(existingConfigs);

    this.servers.set(serverId, {
      id: serverId,
      config,
      process: null,
      tools: [],
      resources: [],
      prompts: [],
      status: "lazy",
      error: null,
      startedAt: null,
    });

    this.emit("server-added", { serverId });
  }

  async removeServer(serverId) {
    await this.stopServer(serverId);
    this.servers.delete(serverId);
    const configs = this._loadServerConfigs();
    delete configs[serverId];
    this._saveServerConfigs(configs);
    this.emit("server-removed", { serverId });
  }

  // ─── Tool Resolution & Execution (public API) ────────────────────────

  /**
   * Normalize a tool entry to a standard LLM-ready schema.
   * Falls back to JSDoc extraction if inputSchema is missing and handler is a function.
   * @private
   */
  _normalizeToolSchema(tool, nameOverride) {
    const name = nameOverride || tool.name || tool.originalName || "unknown";
    let inputSchema = tool.inputSchema;
    let description = tool.description || "";

    // Auto-generate schema from function if missing
    if (!inputSchema && typeof tool.handler === "function") {
      try {
        const extracted = extractSchema(tool.handler);
        if (extracted?.parameters) {
          inputSchema = extracted.parameters;
          description = extracted.description || description;
        }
      } catch {
        // Fallback: empty schema
        inputSchema = { type: "object", properties: {}, required: [] };
      }
    }

    if (!inputSchema) {
      inputSchema = { type: "object", properties: {}, required: [] };
    }

    return { name, description, inputSchema };
  }

  /**
   * Get a tool schema by name from direct-server tools.
   * Does NOT search mounts — use resolveTool() for mount-aware lookup.
   */
  getTool(toolName) {
    const entry = this.toolToServer.get(toolName);
    if (!entry) return null;
    const server = this.servers.get(entry.serverId);
    if (!server) return null;
    return server.tools.find((t) => t.name === entry.originalName) || null;
  }

  /**
   * Execute a tool by name (direct lookup only).
   * Does NOT search mounts — use callToolResolved() for mount-aware execution.
   */
  async callTool(toolName, args) {
    const entry = this.toolToServer.get(toolName);
    if (!entry) throw new Error(`Tool "${toolName}" not found in any MCP server`);
    return this._callToolOnServer(entry.serverId, entry.originalName, args);
  }

  /**
   * Return ALL tool schemas for LLM context injection.
   * Aggregates across direct tools + mounted namespace tools.
   * Called by: tool-definitions.js, context.js, tools.js
   */
  getToolSchemasForLLM() {
    const schemas = [];

    // Direct server tools (includes collision aliases so the LLM can reach
    // every server's copy — bare name resolves to last-registered, alias
    // serverId__toolName always routes to its owner)
    for (const [toolName, entry] of this.toolToServer) {
      const server = this.servers.get(entry.serverId);
      if (!server || server.status !== "connected") continue;
      const tool = server.tools.find((t) => t.name === entry.originalName);
      if (tool) {
        schemas.push(this._normalizeToolSchema(tool, toolName));
      }
    }

    // Mounted namespace tools
    const mountedSchemas = this._mountManager.getAllTools();
    for (const schema of mountedSchemas) {
      if (schema._mountedFrom) {
        schemas.push(this._normalizeToolSchema(schema));
      }
    }

    return schemas;
  }

  /**
   * Public API — execute an MCP tool from tool-executor or SDK.
   * Searches direct tools first, then mounted namespaces.
   * Called by: tool-executor.js, tools.js
   */
  async executeTool(toolName, args) {
    // Direct lookup (collision-aware entry)
    const entry = this.toolToServer.get(toolName);
    if (entry) {
      await this._ensureServerRunning(entry.serverId);
      return this._callToolOnServer(entry.serverId, entry.originalName, args);
    }

    // Mounted namespace lookup
    const resolved = this._mountManager.resolveTool(toolName);
    if (resolved) {
      const { mountPoint, originalName } = resolved;
      const child = mountPoint.child;
      if (typeof child.executeTool === "function") {
        return child.executeTool(originalName, args);
      }
      if (typeof child.callTool === "function") {
        return child.callTool(originalName, args);
      }
      return { error: `Mounted tool "${toolName}" found but child has no execute method` };
    }

    return { error: `MCP tool "${toolName}" not found` };
  }

  // ─── Utilities ───────────────────────────────────────────────────────

  /**
   * Collision-aware tool registration.
   * Bare name: last-registered server wins (preserves existing behavior for
   * pre-alias callers), but on clash we ALSO register a prefixed alias
   * `serverId__toolName` that always routes to the owning server — so no
   * server's tools are silently unreachable.
   */
  _registerToolName(toolName, serverId) {
    const alias = `${serverId}__${toolName}`;
    const existing = this.toolToServer.get(toolName);
    if (!existing) {
      // First registration — bare name only
      this.toolToServer.set(toolName, { serverId, originalName: toolName });
    } else if (existing.serverId === serverId) {
      // Same server re-registering — refresh both
      this.toolToServer.set(toolName, { serverId, originalName: toolName });
      this.toolToServer.set(alias, { serverId, originalName: toolName });
    } else {
      // CLASH — retroactively alias the previous holder, alias the new one,
      // bare name goes to the latest server (preserves pre-fix last-wins behavior)
      this.toolToServer.set(`${existing.serverId}__${toolName}`, {
        serverId: existing.serverId,
        originalName: toolName,
      });
      this.toolToServer.set(alias, { serverId, originalName: toolName });
      this.toolToServer.set(toolName, { serverId, originalName: toolName });
      logger.warn(
        `[MCP] Tool name clash: "${toolName}" (servers "${existing.serverId}" vs "${serverId}") — aliases registered for both; bare name routes to "${serverId}"`,
      );
    }
  }

  getAllServers() {
    const result = [];
    for (const [id, server] of this.servers) {
      const cfg = server.config || {};
      result.push({
        id,
        name: cfg.name || id,
        description: cfg.description || "",
        status: server.status || "stopped",
        toolCount: Array.isArray(server.tools) ? server.tools.length : 0,
        tools: server.tools || [],
        enabled: cfg.enabled !== false,
        autoStart: cfg.autoStart !== false,
        command: cfg.command || "",
        args: cfg.args || [],
        icon: cfg.icon || "🌐",
        category: cfg.category || "general",
        source: cfg.source || null,
        error: server.error || null,
      });
    }
    return result;
  }

  getServerStatus(serverId) {
    const server = this.servers.get(serverId);
    return server ? { status: server.status, toolCount: server.tools.length, error: server.error } : null;
  }

  /**
   * Persist an MCP server's enabled flag and start/stop it to match.
   *
   * Why this exists (2026-12-19 audit): the Extensions toggle used to call
   * mcp-toggle-server (start/stop only) and the renderer derived "✅ Active"
   * from config.enabled — which nothing ever wrote. The switch therefore did
   * nothing for a connected server and could never survive a restart.
   * setServerEnabled is the single writer for the persisted flag:
   *   enabled=false → save config.enabled=false + stopServer (boot skips it)
   *   enabled=true  → save config.enabled=true  + startServer (idempotent)
   * @param {string} serverId
   * @param {boolean} enabled
   * @returns {Promise<{status:string,toolCount:number,error:?string}>}
   */
  async setServerEnabled(serverId, enabled) {
    const server = this.servers.get(serverId);
    if (!server) throw new Error(`Server "${serverId}" not found`);
    const flag = !!enabled;
    const configs = this._loadServerConfigs();
    if (configs[serverId]) {
      configs[serverId] = { ...configs[serverId], enabled: flag };
      this._saveServerConfigs(configs);
    }
    server.config = { ...(server.config || {}), enabled: flag };
    if (flag) {
      await this.startServer(serverId);
    } else {
      await this.stopServer(serverId);
    }
    return this.getServerStatus(serverId);
  }

  async shutdown() {
    for (const [id] of this.servers) {
      await this.stopServer(id);
    }
    this.emit("shutdown");
  }

  // ─── Mount System (FastMCP-inspired composition) ─────────────────────

  /**
   * Mount another MCPManager or PluginSlotManager under a namespace.
   * All child tools become available as namespace_toolName.
   *
   * @param {string} namespace — e.g. "stripe"
   * @param {MCPManager|PluginSlotManager} child
   * @param {object} [opts]
   * @returns {import("./mcp-mount").MountPoint}
   */
  mount(namespace, child, opts) {
    return this._mountManager.mount(namespace, child, opts);
  }

  /**
   * Unmount a previously mounted namespace.
   */
  unmount(namespace) {
    return this._mountManager.unmount(namespace);
  }

  /**
   * Get all mounted namespaces.
   */
  getMounted() {
    return this._mountManager.listMounts();
  }

  /**
   * Get a tool by name, searching through mounted namespaces.
   * The lookup order:
   * 1. Direct tools (this server's own tools)
   * 2. Mounted child tools (namespace_toolName)
   *
   * @returns {{ tool?: object, mountPoint?: MountPoint, originalName?: string, mountPath?: boolean } | null}
   */
  async resolveTool(toolName) {
    // 1. Direct tools
    const direct = await this.getTool(toolName);
    if (direct) return { tool: direct, mountPath: false };

    // 2. Mounted namespace lookups
    const mounted = this._mountManager.resolveTool(toolName);
    if (mounted) {
      return {
        ...mounted,
        mountPath: true,
      };
    }

    return null;
  }

  /**
   * Call a tool, resolving through mount hierarchy.
   */
  async callToolResolved(toolName, args) {
    const resolved = await this.resolveTool(toolName);
    if (!resolved) throw new Error(`Tool "${toolName}" not found`);

    if (resolved.mountPath) {
      // Delegate to mounted child
      const { mountPoint, originalName } = resolved;
      const child = mountPoint.child;
      if (typeof child.executeTool === "function") {
        return child.executeTool(originalName, args);
      }
      if (typeof child.callTool === "function") {
        return child.callTool(originalName, args);
      }
      throw new Error(`Mounted tool "${toolName}" — child has no execute method`);
    }

    return this.callTool(resolved.tool.name, args);
  }
}

function applyExecutionMethods(proto) {
  // class methods are non-enumerable — Object.assign copies none of them (u218 lesson);
  // copy via descriptors so prototype parity (incl. non-enumerability) is exact.
  for (const k of Object.getOwnPropertyNames(MCPExecutionMethods.prototype)) {
    if (k === "constructor") continue;
    Object.defineProperty(proto, k, Object.getOwnPropertyDescriptor(MCPExecutionMethods.prototype, k));
  }
}

module.exports = { applyExecutionMethods };
