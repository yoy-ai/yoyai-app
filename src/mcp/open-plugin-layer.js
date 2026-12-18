/**
 * YOY Open Plugin Layer (OPL)
 *
 * The boundary between YOY's closed-source core and the open plugin ecosystem.
 *
 * ARCHITECTURE:
 * ┌─────────────────────────────────────┐
 * │        YOY CORE (closed source)     │
 * │  main.js, tool-executor, relay,     │
 * │  agent, memory, TTS, STT, etc.      │
 * │  ↕ ONLY communicates via OPL API    │
 * └──────────────┬──────────────────────┘
 *                │ Open Plugin Layer API
 * ┌──────────────┴──────────────────────┐
 * │     PLUGIN ECOSYSTEM (open source)   │
 * │  ~/YOY/Extensions/                  │
 * │  - MCP Servers                      │
 * │  - Skills                           │
 * │  - Connectors                       │
 * └─────────────────────────────────────┘
 *
 * RULES:
 * 1. YOY core NEVER writes to Extensions/ (read-only from core perspective)
 * 2. User actions (download, install) write to Extensions/ via UI → IPC → FS
 * 3. YOY CAN read manifests and scan for plugins
 * 4. YOY CAN start/stop plugin processes (child_process.spawn)
 * 5. YOY CANNOT modify plugin source code
 * 6. Plugins run in isolated child processes — no direct require() into core
 */

const path = require("path");
const os = require("os");
const logger = require("../runtime/logger.js");
const { PluginManifest } = require("./plugin-manifest");
const { scopedFs } = require("../runtime/util/scoped-fs");

class OpenPluginLayer {
  constructor(options = {}) {
    // Canonical extensions dir (encryption-safe) — legacy ~/YOY/Extensions fallback for dev
    this.extensionsDir =
      options.extensionsDir ||
      (() => {
        try {
          return path.join(require("../runtime/paths").getDataDir(), "Extensions");
        } catch (_) {
          return path.join(os.homedir(), "YOY", "Extensions");
        }
      })();
    // Single owner for every fs touch below — paths are plugin names that come
    // from IPC, so resolveInside() refusing "../" is the traversal guard.
    this._fs = scopedFs(this.extensionsDir);
    this._cache = null;
    this._cacheTime = 0;
    this._cacheTTL = 5000; // 5 second cache for scan results
  }

  // ─── READ OPERATIONS (YOY CAN do these) ─────────────────────────────

  /**
   * Scan the Extensions directory for all plugins.
   * Returns cached results if less than 5 seconds old.
   */
  scan() {
    const now = Date.now();
    if (this._cache && now - this._cacheTime < this._cacheTTL) {
      return this._cache;
    }

    const result = PluginManifest.scanDirectory(this.extensionsDir);
    this._cache = result;
    this._cacheTime = now;
    return result;
  }

  /**
   * Get a single plugin by name.
   */
  getPlugin(name) {
    const { plugins } = this.scan();
    return plugins.find((p) => p.manifest.name === name) || null;
  }

  /**
   * Get all plugin manifests (validated).
   */
  getAllManifests() {
    const { plugins } = this.scan();
    return plugins.map((p) => p.manifest);
  }

  /**
   * Get invalid plugins (for UI error display).
   */
  getInvalidPlugins() {
    const { invalid } = this.scan();
    return invalid;
  }

  /**
   * Check if a plugin exists and is valid.
   */
  isValid(name) {
    return this.getPlugin(name) !== null;
  }

  /**
   * Get the absolute path to a plugin's directory.
   */
  getPluginDir(name) {
    return path.join(this.extensionsDir, name);
  }

  /**
   * Get stats about the plugin ecosystem.
   */
  getStats() {
    const { plugins, invalid } = this.scan();
    return {
      totalInstalled: plugins.length + invalid.length,
      validPlugins: plugins.length,
      invalidPlugins: invalid.length,
      byType: plugins.reduce((acc, p) => {
        acc[p.manifest.type] = (acc[p.manifest.type] || 0) + 1;
        return acc;
      }, {}),
      byCategory: plugins.reduce((acc, p) => {
        const cat = p.manifest.category || "uncategorized";
        acc[cat] = (acc[cat] || 0) + 1;
        return acc;
      }, {}),
    };
  }

  // ─── LIFECYCLE OPERATIONS (user-initiated only) ─────────────────────

  /**
   * Register a plugin from a downloaded/installed directory.
   * Called ONLY via IPC when user clicks "Install" in the marketplace UI.
   * Does NOT modify plugin files — just creates the config entry.
   */
  async registerPlugin(pluginDir) {
    const result = PluginManifest.loadFromDir(pluginDir);
    if (!result.valid) {
      throw new Error(`Invalid plugin: ${result.errors.join(", ")}`);
    }

    this._invalidateCache();
    return result;
  }

  /**
   * Unregister a plugin. Called ONLY via IPC when user clicks "Remove".
   * Removes the plugin directory from Extensions/.
   */
  async unregisterPlugin(name) {
    if (!this._fs.exists(name)) {
      throw new Error(`Plugin "${name}" not found in Extensions/`);
    }

    // Safety check: don't remove non-plugin directories
    if (!this._fs.exists(`${name}/yoy-plugin.json`)) {
      throw new Error(`"${name}" is not a valid YOY plugin (no manifest)`);
    }

    this._fs.removeTree(name);
    this._invalidateCache();
    logger.debug(`[OPL] Plugin "${name}" removed from Extensions/`);
    return { removed: name };
  }

  // ─── BOUNDARY ENFORCEMENT ──────────────────────────────────────────

  /**
   * Verify that the Extensions directory is in the expected state.
   * Called on startup to detect tampering.
   */
  verifyBoundary() {
    const issues = [];

    // Create Extensions/ if missing; an empty root scans clean below
    this._fs.ensureDir(".");

    // Check for files that shouldn't be at the root of Extensions/
    for (const entry of this._fs.list()) {
      // Only directories are allowed at the root
      if (!this._fs.isDirectory(entry)) {
        issues.push(`Unexpected file at Extensions root: ${entry}`);
      }
    }

    // Validate each plugin directory
    const { invalid } = this.scan();
    for (const inv of invalid) {
      issues.push(`Invalid plugin in ${path.basename(inv.dir)}: ${inv.errors.join("; ")}`);
    }

    return {
      status: issues.length === 0 ? "OK" : "WARNING",
      issues,
    };
  }

  /**
   * Export the plugin list for the MCP Manager to consume.
   * This is the bridge between the OPL and MCP Manager.
   */
  getMcpServerConfigs() {
    const { plugins } = this.scan();
    const configs = {};

    for (const p of plugins) {
      if (p.manifest.type !== "mcp") continue;
      const mcp = p.manifest.mcp;
      if (!mcp) continue;

      configs[p.manifest.name] = {
        name: p.manifest.displayName,
        description: p.manifest.description,
        command: mcp.command,
        args: mcp.args.map((a) => {
          // Resolve relative paths to absolute
          if (typeof a === "string" && (a.startsWith("./") || a.startsWith("../"))) {
            return path.resolve(p.dir, a);
          }
          return a;
        }),
        env: mcp.env || {},
        enabled: true, // Will be managed by slot manager
        type: "mcp",
        source: "opl", // Marks this as coming from the open plugin layer
        pluginDir: p.dir,
        verified: p.manifest.verified || false,
      };
    }

    return configs;
  }

  // ─── INTERNAL ──────────────────────────────────────────────────────

  _invalidateCache() {
    // Single owner for every fs touch below — paths are plugin names that come
    // from IPC, so resolveInside() refusing "../" is the traversal guard.
    this._fs = scopedFs(this.extensionsDir);
    this._cache = null;
    this._cacheTime = 0;
  }
}

module.exports = { OpenPluginLayer };
