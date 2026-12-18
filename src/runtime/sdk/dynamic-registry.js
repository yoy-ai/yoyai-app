const logger = require("../logger.js");
/**
 * SDK Dynamic Tool Registry
 * Holds tools that are generated at runtime (e.g. from installed apps via AppControl).
 * These are wired into ToolExecutor and sdk/tools.js alongside the static registry.
 * Migrated from yar/tools/dynamic-registry.js (PR #82 — YAR graveyard cleanup).
 *
 * Architecture:
 *   Static registry (sdk/tools.js)        ← 58+ built-in tools
 *   Dynamic registry (this file)          ← N app-control tools, generated on startup
 *
 * Flow:
 *   AppControlEngine scans apps → generates schema+executor → registers here
 *   ToolExecutor.execute() checks this registry in its default case
 *   situate.js appends getSchemas() to the system prompt tool list
 */

class DynamicToolRegistry {
  constructor() {
    this._tools = new Map(); // name → { schema, executor }
    this._metadata = new Map(); // name → { appName, controlMethod, addedAt }
  }

  /**
   * Register a dynamically generated tool.
   * @param {string} name - Tool name (e.g. "use_calculator")
   * @param {object} schema - OpenAI function calling schema
   * @param {Function} executorFn - async (args) => string
   * @param {object} meta - { appName, controlMethod, icon }
   */
  register(name, schema, executorFn, meta = {}) {
    this._tools.set(name, { schema, executor: executorFn });
    this._metadata.set(name, { ...meta, addedAt: Date.now() });
    logger.debug(
      `[DynamicRegistry] ✅ Registered: ${name} (${meta.controlMethod || "unknown"} → ${meta.appName || "?"})`,
    );
  }

  has(name) {
    return this._tools.has(name);
  }

  /**
   * Update an existing tool's schema (e.g. refresh use_app description with new apps).
   * Executor stays the same unless provided.
   */
  update(name, schemaPatch, executorFn = null) {
    if (!this._tools.has(name)) return;
    const existing = this._tools.get(name);
    const updatedSchema = { ...existing.schema, ...schemaPatch };
    if (schemaPatch.function) {
      updatedSchema.function = { ...existing.schema.function, ...schemaPatch.function };
    }
    this._tools.set(name, {
      schema: updatedSchema,
      executor: executorFn || existing.executor,
    });
  }

  async execute(name, args) {
    if (!this._tools.has(name)) {
      throw new Error(`Dynamic tool not found: ${name}`);
    }
    const { executor } = this._tools.get(name);
    return await executor(args);
  }

  /** [debt 2026-11-14] Single owner: OpenAI schema → YAR tool (was duplicated inline). */
  toYARTool(name) {
    const entry = this._tools.get(name);
    if (!entry) return null;
    const fn = (entry.schema && entry.schema.function) || {};
    return {
      description: fn.description || "",
      inputSchema: fn.parameters || { type: "object", properties: {} },
      execute: async (args) => this.execute(name, args),
    };
  }

  /** Get all schemas — injected into system prompt by situate.js */
  getSchemas() {
    return Array.from(this._tools.values()).map((t) => t.schema);
  }

  getNames() {
    return Array.from(this._tools.keys());
  }

  getMetadata(name) {
    return this._metadata.get(name) || null;
  }

  /** [AUDIT P1 fix 2026-11-07] Public accessor — tool-tables-agents.js user_browser
   *  injection destructured a `get` export that never existed; the registry only
   *  had internal _tools.get(). This restores the intended lookup. */
  get(name) {
    return this._tools.get(name) || null;
  }

  size() {
    return this._tools.size;
  }

  /** Summary string for logging */
  summary() {
    if (this._tools.size === 0) return "No dynamic tools registered";
    const names = Array.from(this._tools.keys()).join(", ");
    return `${this._tools.size} dynamic tool(s): ${names}`;
  }
}

// Singleton — shared across YAR and tool executor
const _instance = new DynamicToolRegistry();
module.exports = { DynamicToolRegistry, dynamicRegistry: _instance };
