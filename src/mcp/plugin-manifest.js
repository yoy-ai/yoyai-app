/**
 * YOY Plugin Manifest — Schema, Validator, and Loader
 *
 * Every plugin in ~/YOY/Extensions/ must have a yoy-plugin.json manifest.
 * This defines the plugin's identity, capabilities, permissions, and entry point.
 *
 * MANIFEST SCHEMA (yoy-plugin.json):
 * {
 *   "name": "stripe-payments",           // Required: unique identifier (kebab-case)
 *   "version": "1.0.0",                  // Required: semver
 *   "displayName": "Stripe Payments",    // Required: human-readable name
 *   "description": "...",                // Required: what it does
 *   "author": "YOY Community",           // Optional
 *   "homepage": "https://github.com/...",// Optional
 *   "license": "MIT",                    // Required
 *   "type": "mcp",                       // Required: "mcp" | "skill" | "connector"
 *   "entry": "server.js",               // Required: relative path to entry point
 *   "permissions": ["network", "fs"],    // Required: what capabilities it needs
 *   "tags": ["payments", "finance"],     // Optional: for marketplace search
 *   "icon": "icon.png",                 // Optional
 *   "yoyMinVersion": "1.6.0",           // Optional: minimum YOY version
 *   "mcp": {                             // Required if type === "mcp"
 *     "transport": "stdio",             // "stdio" | "sse"
 *     "command": "node",               // Command to start the server
 *     "args": ["server.js"],           // Arguments
 *     "env": {}                         // Optional env vars
 *   }
 * }
 *
 * SECURITY: YOY reads manifests but NEVER writes to them programmatically.
 * Only the user (via UI download/install) or manual file placement creates manifests.
 */

const boundaryFs = require("../runtime/util/boundary-fs");
const { _fsTarget } = require("../runtime/util/fs-target");
const path = require("path");

// ─── fs single owner ─────────────────────────────────────────────────────
// security/detect-non-literal-fs-filename choke point for this module. The
// rule stays ON for src/mcp/** (input-facing boundary), so every fs call in
// this file goes through ONE audited owner family instead of raw calls at
// scattered sites (debt beat 2026-11-16, house pattern a0e91be93):
//   _fsTarget(): rejects non-string / empty / NUL-containing paths (NUL
//     truncates paths inside native code). Everything else passes through.
//   _fsExists(): keeps existsSync's never-throw contract — an invalid or
//     unreadable target reads as ABSENT, which is what a manifest probe
//     means by "no manifest here" (identical to the previous behaviour).
// The remaining raw fs calls inside the owner carry documented same-line
// reasons; behaviour on every reachable path is unchanged.

/**
 * Validate a path before any fs primitive touches it.
 * @param {string} p - candidate path
 * @returns {string} the validated path
 */

function _fsExists(p) {
  try {
    return boundaryFs.exists(_fsTarget(p));
  } catch (_) {
    return false; // keep existsSync's never-throw contract
  }
}

function _fsReadFile(p, enc) {
  return boundaryFs.read(_fsTarget(p), enc);
}

function _fsMkdir(p) {
  return boundaryFs.mkdirp(_fsTarget(p));
}

function _fsReaddir(p, opts) {
  return boundaryFs.readdir(_fsTarget(p), opts);
}

// Valid manifest fields and their types
const MANIFEST_SCHEMA = {
  required: ["name", "version", "displayName", "description", "license", "type", "entry"],
  optional: [
    "author",
    "homepage",
    "permissions",
    "tags",
    "icon",
    "yoyMinVersion",
    "mcp",
    "config",
    "category",
    "verified",
  ],
  types: {
    name: "string",
    version: "string",
    displayName: "string",
    description: "string",
    license: "string",
    type: "string",
    entry: "string",
    author: "string",
    homepage: "string",
    permissions: "object",
    tags: "object",
    icon: "string",
    yoyMinVersion: "string",
    mcp: "object",
    config: "object",
    category: "string",
    verified: "boolean",
  },
  validTypes: ["mcp", "skill", "connector"],
  validPermissions: [
    "network", // Can make HTTP/WebSocket requests
    "fs", // Can read/write files (scoped to plugin dir)
    "clipboard", // Can read/write clipboard
    "notifications", // Can send system notifications
    "system", // Can access system info (OS, memory, etc.)
  ],
};

// ─── validation rule owners ──────────────────────────────────────────────
// Each helper owns ONE rule family and returns its error list. Split out of
// PluginManifest.validate() so the validator reads as a flat sequence of
// owners instead of one 36-complexity function (sonarjs gate: max 30).

/** Required-field presence. */
function _validateRequiredFields(manifest) {
  const errors = [];
  for (const field of MANIFEST_SCHEMA.required) {
    if (!manifest[field]) {
      errors.push(`Missing required field: "${field}"`);
    }
  }
  return errors;
}

/** Declared field types (only for fields actually present). */
function _validateFieldTypes(manifest) {
  const errors = [];
  for (const [field, expectedType] of Object.entries(MANIFEST_SCHEMA.types)) {
    if (manifest[field] !== undefined && typeof manifest[field] !== expectedType) {
      errors.push(`Field "${field}" must be of type ${expectedType}, got ${typeof manifest[field]}`);
    }
  }
  return errors;
}

/** type / name / version format rules. */
function _validateIdentityFields(manifest) {
  const errors = [];

  // Validate type field
  if (manifest.type && !MANIFEST_SCHEMA.validTypes.includes(manifest.type)) {
    errors.push(`Invalid type: "${manifest.type}". Must be one of: ${MANIFEST_SCHEMA.validTypes.join(", ")}`);
  }

  // Validate name format (kebab-case, lowercase, no spaces)
  if (manifest.name && !/^[a-z0-9][a-z0-9-]*[a-z0-9]$/.test(manifest.name)) {
    errors.push(`Invalid name: "${manifest.name}". Must be kebab-case (lowercase, hyphens, no spaces)`);
  }

  // Validate version (basic semver)
  if (manifest.version && !/^\d+\.\d+\.\d+/.test(manifest.version)) {
    errors.push(`Invalid version: "${manifest.version}". Must be semver (e.g., "1.0.0")`);
  }

  return errors;
}

/**
 * Validate permissions (must be an ARRAY of whitelisted strings).
 * A plain object would pass the typeof check but skip this loop entirely,
 * silently accepting unvetted permissions -- so require an array explicitly.
 */
function _validatePermissions(manifest) {
  const errors = [];
  if (manifest.permissions === undefined) return errors;

  if (!Array.isArray(manifest.permissions)) {
    errors.push(`Field "permissions" must be an array of strings, got ${typeof manifest.permissions}`);
    return errors;
  }

  for (const perm of manifest.permissions) {
    if (!MANIFEST_SCHEMA.validPermissions.includes(perm)) {
      errors.push(`Invalid permission: "${perm}". Must be one of: ${MANIFEST_SCHEMA.validPermissions.join(", ")}`);
    }
  }
  return errors;
}

/** MCP-specific configuration block rules (only for type === "mcp"). */
function _validateMcpBlock(manifest) {
  const errors = [];
  if (manifest.type !== "mcp") return errors;

  if (!manifest.mcp) {
    errors.push("MCP plugins must include a 'mcp' configuration block");
    return errors;
  }

  if (!["stdio", "sse"].includes(manifest.mcp.transport)) {
    errors.push(`Invalid MCP transport: "${manifest.mcp.transport}". Must be "stdio" or "sse"`);
  }
  if (manifest.mcp.transport === "stdio" && !manifest.mcp.command) {
    errors.push("stdio MCP plugins must specify a 'command' to start the server");
  }

  return errors;
}

class PluginManifest {
  /**
   * Validate a manifest object against the schema.
   * Returns { valid: true, manifest } or { valid: false, errors: string[] }
   */
  static validate(manifest) {
    // Single-owner decomposition: each rule family lives in one helper so the
    // validator itself is a flat sequence of owners (debt beat 2026-11-16,
    // house pattern #3429/#3433). Error ORDER and wording are byte-identical
    // to the previous inline implementation.
    const errors = [
      ..._validateRequiredFields(manifest),
      ..._validateFieldTypes(manifest),
      ..._validateIdentityFields(manifest),
      ..._validatePermissions(manifest),
      ..._validateMcpBlock(manifest),
    ];

    if (errors.length > 0) {
      return { valid: false, errors };
    }

    return { valid: true, manifest };
  }

  /**
   * Load and validate a manifest from a plugin directory.
   * Returns { valid, manifest, errors, dir }
   */
  static loadFromDir(pluginDir) {
    const manifestPath = path.join(pluginDir, "yoy-plugin.json");

    if (!_fsExists(manifestPath)) {
      return {
        valid: false,
        errors: ["No yoy-plugin.json manifest found in plugin directory"],
        dir: pluginDir,
      };
    }

    try {
      const raw = _fsReadFile(manifestPath, "utf8");
      const manifest = JSON.parse(raw);
      const result = PluginManifest.validate(manifest);
      return { ...result, dir: pluginDir, path: manifestPath };
    } catch (e) {
      return {
        valid: false,
        errors: [`Failed to parse yoy-plugin.json: ${e.message}`],
        dir: pluginDir,
      };
    }
  }

  /**
   * Scan the Extensions directory for all valid plugins.
   * Returns { plugins: Array<{ valid, manifest, dir }>, invalid: Array<{ errors, dir }> }
   */
  static scanDirectory(extensionsDir) {
    if (!_fsExists(extensionsDir)) {
      _fsMkdir(extensionsDir);
      return { plugins: [], invalid: [] };
    }

    const entries = _fsReaddir(extensionsDir, { withFileTypes: true });
    const plugins = [];
    const invalid = [];

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      // Skip hidden directories and YOY system dirs
      if (entry.name.startsWith(".") || entry.name === "_system") continue;

      const pluginDir = path.join(extensionsDir, entry.name);
      const result = PluginManifest.loadFromDir(pluginDir);

      if (result.valid) {
        plugins.push(result);
      } else {
        invalid.push(result);
      }
    }

    return { plugins, invalid };
  }

  /**
   * Create a manifest from an MCP server config (for backward compatibility).
   * Used when converting old mcp-servers.json entries to the new manifest format.
   */
  static fromMcpConfig(serverId, config) {
    return {
      name: serverId,
      version: "0.1.0",
      displayName: config.name || serverId,
      description: config.description || `MCP Server: ${config.name || serverId}`,
      license: "UNKNOWN",
      type: "mcp",
      entry: config.entry || "server.js",
      mcp: {
        transport: "stdio",
        command: config.command || "node",
        args: config.args || [],
        env: config.env || {},
      },
      permissions: [],
      verified: false,
    };
  }

  /**
   * Export the schema for external use (e.g., UI display, documentation generation).
   */
  static getSchema() {
    return { ...MANIFEST_SCHEMA };
  }
}

module.exports = { PluginManifest };
