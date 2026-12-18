/**
 * MCP Mount System — Server/Skill Composition Engine
 *
 * FastMCP-inspired: enables MCP servers and skills to be composed together
 * with namespace prefixing. When Server A mounts Server B under namespace "db",
 * all of B's tools become available as "db_listUsers", "db_queryTable", etc.
 *
 * DESIGN:
 *   ┌──────────────────────────────────────────┐
 *   │          Parent MCPManager (YOY Core)      │
 *   │  tools: [web_search, memory_read, ...]     │
 *   │                                            │
 *   │  ┌─ mount("stripe") ────────────────────┐  │
 *   │  │  Stripe MCP Server                    │  │
 *   │  │  tools: [createPayment, listInvoices] │  │
 *   │  │  → stripe_createPayment               │  │
 *   │  │  → stripe_listInvoices                │  │
 *   │  └──────────────────────────────────────┘  │
 *   │                                            │
 *   │  ┌─ mount("postgres") ──────────────────┐  │
 *   │  │  PostgreSQL MCP Server                 │  │
 *   │  │  tools: [query, listTables]            │  │
 *   │  │  → postgres_query                      │  │
 *   │  │  → postgres_listTables                 │  │
 *   │  └──────────────────────────────────────┘  │
 *   └──────────────────────────────────────────┘
 *
 * RULES:
 *   1. Namespace is always lowercase, alphanumeric + hyphens
 *   2. Duplicate mount names throw (no silent overwrites)
 *   3. Mounted tools inherit parent's permission scope
 *   4. Unmounting removes all prefixed tools atomically
 *   5. Nested mounting supported (A → B → C = a_b_c_tool)
 *
 * @module mcp-mount
 */

const logger = require("../runtime/logger.js");

// ─── NAMESPACE VALIDATION ────────────────────────────────────────────

const VALID_NAMESPACE = /^[a-z][a-z0-9-]*$/;

/**
 * Validate and sanitize a mount namespace.
 */
function validateNamespace(ns) {
  if (!ns || typeof ns !== "string") {
    throw new Error(`Mount namespace must be a non-empty string, got: ${typeof ns}`);
  }
  const cleaned = ns
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-");
  if (!VALID_NAMESPACE.test(cleaned)) {
    throw new Error(
      `Invalid mount namespace "${ns}". Must be lowercase alphanumeric with hyphens (e.g. "stripe", "my-db").`,
    );
  }
  return cleaned;
}

// ─── MOUNT POINT ─────────────────────────────────────────────────────

class MountPoint {
  /**
   * @param {string} namespace — e.g. "stripe"
   * @param {MCPManager|PluginSlotManager} child — the mounted server/skill manager
   */
  constructor(namespace, child) {
    this.namespace = validateNamespace(namespace);
    this.child = child;
    this.mountedAt = Date.now();
    this.active = true;

    /** @type {Map<string, { originalName: string, prefixedName: string, schema: object }>} */
    this.toolMap = new Map();

    /** @type {Map<string, string>} — prefixedName → originalName for fast lookup */
    this.reverseMap = new Map();
  }

  /**
   * Get prefixed tool name.
   */
  prefix(name) {
    return `${this.namespace}_${name}`;
  }

  /**
   * Register a tool from the child into this mount point.
   */
  registerTool(originalName, schema) {
    const prefixedName = this.prefix(originalName);

    if (this.toolMap.has(prefixedName)) {
      logger.warn(`[Mount] Tool "${prefixedName}" already registered in namespace "${this.namespace}" — skipping`);
      return null;
    }

    const entry = {
      originalName,
      prefixedName,
      schema: {
        ...schema,
        name: prefixedName, // Override tool name with prefixed version
        _mountedFrom: {
          namespace: this.namespace,
          originalName,
        },
      },
    };

    this.toolMap.set(prefixedName, entry);
    this.reverseMap.set(prefixedName, originalName);

    return entry;
  }

  /**
   * Get all prefixed tool schemas ready for LLM injection.
   */
  getToolSchemas() {
    const schemas = [];
    for (const [_, entry] of this.toolMap) {
      schemas.push(entry.schema);
    }
    return schemas;
  }

  /**
   * Resolve a prefixed tool name back to original.
   */
  resolveOriginal(prefixedName) {
    return this.reverseMap.get(prefixedName) || null;
  }

  /**
   * Check if a prefixed name belongs to this mount.
   */
  owns(prefixedName) {
    return this.reverseMap.has(prefixedName);
  }

  /**
   * Get tool count.
   */
  get toolCount() {
    return this.toolMap.size;
  }

  /**
   * Clean up this mount point.
   */
  destroy() {
    this.toolMap.clear();
    this.reverseMap.clear();
    this.active = false;
  }
}

// ─── MOUNT MANAGER ───────────────────────────────────────────────────

class MountManager {
  constructor(parent) {
    /** @type {MCPManager|PluginSlotManager} */
    this.parent = parent;

    /** @type {Map<string, MountPoint>} — namespace → MountPoint */
    this.mounts = new Map();

    /** @type {Map<string, MountPoint>} — prefixedToolName → MountPoint */
    this.toolIndex = new Map();
  }

  /**
   * Mount a child MCPManager or PluginSlotManager under a namespace.
   *
   * @param {string} namespace — Namespace prefix (e.g. "stripe", "db")
   * @param {MCPManager|PluginSlotManager} child — The server/skill manager to mount
   * @param {object} [opts]
   * @param {string[]} [opts.includeTools] — Specific tools to mount (default: all)
   * @param {string[]} [opts.excludeTools] — Tools to exclude
   * @returns {MountPoint}
   */
  mount(namespace, child, opts = {}) {
    const ns = validateNamespace(namespace);

    // Check for duplicate
    if (this.mounts.has(ns)) {
      throw new Error(`Namespace "${ns}" is already mounted. Unmount it first with unmount("${ns}").`);
    }

    const mountPoint = new MountPoint(ns, child);

    // Get child's tools
    const childTools = this._getChildTools(child);

    // Apply include/exclude filters
    const includeSet = opts.includeTools ? new Set(opts.includeTools) : null;
    const excludeSet = opts.excludeTools ? new Set(opts.excludeTools) : null;

    let registered = 0;
    for (const tool of childTools) {
      const name = tool.name || tool.id;

      // Apply filters
      if (includeSet && !includeSet.has(name)) continue;
      if (excludeSet?.has(name)) continue;

      const entry = mountPoint.registerTool(name, tool);
      if (entry) {
        this.toolIndex.set(entry.prefixedName, mountPoint);
        registered++;
      }
    }

    this.mounts.set(ns, mountPoint);
    logger.info(`[Mount] "${ns}" mounted with ${registered} tool(s) → parent now has ${this.totalToolCount} total`);

    return mountPoint;
  }

  /**
   * Unmount a namespace, removing all its tools.
   *
   * @param {string} namespace
   */
  unmount(namespace) {
    // mount() stores under validateNamespace()'s normalized key -- normalize
    // here too, otherwise unmount("My DB") cannot find the "my-db" mount.
    let ns;
    try {
      ns = validateNamespace(namespace);
    } catch (_) {
      logger.warn("[Mount] Cannot unmount invalid namespace");
      return false;
    }
    const mountPoint = this.mounts.get(ns);
    if (!mountPoint) {
      logger.warn(`[Mount] Cannot unmount "${namespace}" — not mounted`);
      return false;
    }

    // Remove from tool index
    for (const prefixedName of mountPoint.toolMap.keys()) {
      this.toolIndex.delete(prefixedName);
    }

    mountPoint.destroy();
    this.mounts.delete(ns);

    logger.info(`[Mount] "${namespace}" unmounted — parent now has ${this.totalToolCount} total tools`);
    return true;
  }

  /**
   * List all mounted namespaces.
   */
  listMounts() {
    const result = [];
    for (const [ns, mount] of this.mounts) {
      result.push({
        namespace: ns,
        toolCount: mount.toolCount,
        mountedAt: mount.mountedAt,
        active: mount.active,
      });
    }
    return result;
  }

  /**
   * Get ALL tools (parent + all mounted) as unified LLM-ready schemas.
   */
  getAllTools() {
    const allTools = [];

    // Parent's own tools
    const parentTools = this._getChildTools(this.parent);
    allTools.push(...parentTools);

    // Mounted tools with prefixed names
    for (const [_, mount] of this.mounts) {
      allTools.push(...mount.getToolSchemas());
    }

    return allTools;
  }

  /**
   * Resolve a prefixed tool call to (mountPoint, originalName).
   * Returns null if the tool belongs to the parent (no prefix match).
   *
   * @param {string} toolName
   * @returns {{ mountPoint: MountPoint, originalName: string } | null}
   */
  resolveTool(toolName) {
    // Check if any mount owns this tool
    for (const [ns, mount] of this.mounts) {
      if (toolName.startsWith(ns + "_")) {
        const originalName = mount.resolveOriginal(toolName);
        if (originalName) {
          return { mountPoint: mount, originalName };
        }
      }
    }
    return null;
  }

  /**
   * Check if a tool name belongs to a mounted namespace.
   */
  isMountedTool(toolName) {
    return this.toolIndex.has(toolName);
  }

  /**
   * Get the number of mounted namespaces.
   */
  get mountCount() {
    return this.mounts.size;
  }

  /**
   * Get total tool count across parent + all mounts.
   */
  get totalToolCount() {
    let count = this._getChildTools(this.parent).length;
    for (const [_, mount] of this.mounts) {
      count += mount.toolCount;
    }
    return count;
  }

  /**
   * Get the system prompt injection for all mounted skills/servers.
   */
  getMountPromptInjection() {
    if (this.mounts.size === 0) return "";

    let injection = "\n## 🔗 MOUNTED SERVERS & SKILLS\n";
    for (const [ns, mount] of this.mounts) {
      injection += `- **${ns}** — ${mount.toolCount} tool(s) active\n`;
    }
    injection += `> Total: ${this.totalToolCount} tools available across ${this.mounts.size + 1} server(s)\n\n`;

    return injection;
  }

  /**
   * Mount a SKILL.md-based skill under a namespace.
   * This is the lightweight version — skills inject prompt content, not tools.
   *
   * @param {string} namespace
   * @param {object} skill — { id, name, content, description }
   */
  mountSkill(namespace, skill) {
    const ns = validateNamespace(namespace);

    if (this.mounts.has(ns)) {
      throw new Error(`Namespace "${ns}" is already mounted.`);
    }

    const mountPoint = new MountPoint(ns, { type: "skill", ...skill });

    // Skills don't have tools — they inject prompt content
    // But we still register them for namespace tracking
    this.mounts.set(ns, mountPoint);
    logger.info(`[Mount] Skill "${skill.name}" mounted as "${ns}"`);

    return mountPoint;
  }

  /**
   * Get skill prompt injection for mounted skills.
   */
  getSkillPromptInjection() {
    if (this.mounts.size === 0) return "";

    let injection = "";
    for (const [ns, mount] of this.mounts) {
      if (mount.child?.type === "skill" && mount.child?.content) {
        injection += `\n### 🔌 Mounted Skill: ${mount.child.name} (/${ns})\n`;
        injection += `> ${mount.child.description || "No description"}\n\n`;
        injection += mount.child.content;
        injection += "\n---\n";
      }
    }
    return injection;
  }

  // ─── INTERNALS ─────────────────────────────────────────────────────

  /**
   * Extract tool list from a child (MCPManager or PluginSlotManager).
   * @private
   */
  _getChildTools(child) {
    // MCPManager
    if (typeof child.getAllToolSchemas === "function") {
      return child.getAllToolSchemas();
    }

    // PluginSlotManager — skills don't have tools, they inject prompt content
    if (typeof child.listSkills === "function") {
      return []; // Skills have prompt content, not tools
    }

    // Plain array of tool schemas
    if (Array.isArray(child)) {
      return child;
    }

    // Object with tools array
    if (child?.tools && Array.isArray(child.tools)) {
      return child.tools;
    }

    return [];
  }
}

// ─── EXPORTS ─────────────────────────────────────────────────────────

module.exports = {
  MountPoint,
  MountManager,
};
