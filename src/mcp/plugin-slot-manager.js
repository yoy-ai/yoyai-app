/**
 * Plugin Slot Manager — file-based SKILL.md skill management.
 *
 * Design:
 *   - Users load SKILL.md files (downloaded from community / created manually)
 *   - maxSlots: 3 for public (free tier), 0 = unlimited for sandbox/HQ builds
 *   - Each skill injects its content into the agent's system prompt
 *   - Character limit enforced (default 15K chars total) to prevent context overflow
 *   - Enable/disable/remove are instant — no server processes
 *   - Removed skills are completely cleaned from prompt injection
 *
 * @module plugin-slot-manager
 */

const boundaryFs = require("../runtime/util/boundary-fs");
const { _fsTarget } = require("../runtime/util/fs-target");
const path = require("path");
const os = require("os");

// ─── fs single owner ─────────────────────────────────────────────────────
// security/detect-non-literal-fs-filename stays ON for src/mcp/** (input-facing
// boundary). Raw fs is gone from this file: the four _fs* wrappers below delegate
// to boundaryFs, the tree's single fs owner, so no inline mute is needed here.
//   _fsTarget(): rejects non-string / empty / NUL-containing paths (NUL
//     truncates paths inside native code). Everything else passes through.
//   registerSkill paths arrive from the UI/IPC boundary; state paths are
//   built by _getStatePath() from configDir. An invalid target either reads
//   as absent (existsSync contract, see _fsExists) or throws inside the
//   callers' existing try/catch — no change to any reachable behaviour.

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

function _fsWriteFile(p, data, enc) {
  return boundaryFs.write(_fsTarget(p), data, enc);
}

const DEFAULT_MAX_SLOTS = 0; // Unlimited for every edition (Boss directive 2026-12-21)
const DEFAULT_MAX_CONTEXT_CHARS = 15000;

class PluginSlotManager {
  /**
   * @param {object} opts
   * @param {number} [opts.maxSlots=3] — 0 means unlimited (sandbox/HQ builds)
   * @param {number} [opts.maxContextChars=15000]
   * @param {string} [opts.configDir]
   */
  constructor(opts = {}) {
    this.maxSlots = opts.maxSlots !== undefined ? opts.maxSlots : DEFAULT_MAX_SLOTS;
    this.maxContextChars = opts.maxContextChars || DEFAULT_MAX_CONTEXT_CHARS;
    this.configDir = opts.configDir || path.join(os.homedir(), ".yoy", "config");
    this.mcpManager = opts.mcpManager || null;
    this.isUnlimited = this.maxSlots === 0;

    // Skills registry: Map<skillId, { id, name, description, content, charCount, enabled, addedAt }>
    this.skills = new Map();

    this._loadState();
  }

  // ─── SKILL MANAGEMENT ──────────────────────────────────────────────────

  /**
   * Register a new skill from a SKILL.md file.
   * @param {string} filePath - Path to the SKILL.md file
   * @returns {{ success: boolean, skill?: object, error?: string }}
   */
  registerSkill(filePath) {
    if (!_fsExists(filePath)) {
      return { success: false, error: "File not found" };
    }

    const raw = _fsReadFile(filePath, "utf8");

    // Parse YAML frontmatter + markdown body
    const parsed = this._parseSkillMd(raw);
    if (!parsed.name) {
      return {
        success: false,
        error: "Skill must have a name in YAML frontmatter (---\\nname: ...) or first # heading",
      };
    }

    // Generate unique ID
    const id = parsed.name
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "-")
      .replace(/-+/g, "-");

    // Check if already registered
    if (this.skills.has(id)) {
      return { success: false, error: `Skill "${parsed.name}" is already registered. Remove it first to reload.` };
    }

    const content = parsed.body.trim();
    const charCount = content.length;

    const skill = {
      id,
      name: parsed.name,
      description: parsed.description || content.substring(0, 100) + "...",
      version: parsed.version || "1.0.0",
      author: parsed.author || "Unknown",
      category: parsed.category || "general",
      content,
      charCount,
      enabled: false,
      addedAt: Date.now(),
      filePath: filePath,
    };

    this.skills.set(id, skill);
    this._saveState();

    return { success: true, skill };
  }

  /**
   * Remove a skill from the registry.
   * @param {string} skillId
   */
  removeSkill(skillId) {
    if (!this.skills.has(skillId)) {
      return { success: false, error: "Skill not found" };
    }
    this.skills.delete(skillId);
    this._saveState();
    return { success: true };
  }

  /**
   * Toggle a skill on/off.
   * @param {string} skillId
   * @param {boolean} enabled
   */
  toggleSkill(skillId, enabled) {
    const skill = this.skills.get(skillId);
    if (!skill) {
      return { success: false, error: "Skill not found" };
    }

    if (enabled) {
      // Check slot limit (skip if unlimited)
      if (!this.isUnlimited) {
        const activeCount = this._countActive();
        if (activeCount >= this.maxSlots) {
          return { success: false, error: `Max ${this.maxSlots} active skills reached. Disable another skill first.` };
        }
      }

      // Check context char limit
      const currentChars = this._countActiveChars();
      if (currentChars + skill.charCount > this.maxContextChars) {
        return {
          success: false,
          error: `Context limit exceeded. This skill adds ${skill.charCount} chars, but only ${this.maxContextChars - currentChars} remaining of ${this.maxContextChars} max.`,
        };
      }
    }

    skill.enabled = enabled;
    this._saveState();
    return { success: true };
  }

  /**
   * List all registered skills.
   */
  listSkills() {
    const result = [];
    for (const [id, skill] of this.skills) {
      result.push({
        id: skill.id,
        name: skill.name,
        description: skill.description,
        version: skill.version,
        author: skill.author,
        category: skill.category,
        charCount: skill.charCount,
        enabled: skill.enabled,
        addedAt: skill.addedAt,
        builtin: !!skill.builtin,
        starter: !!skill.starter,
        source: skill.source || null,
      });
    }
    return result;
  }

  /**
   * Unified catalog consumed by UI and LLM awareness paths.
   * Keep this API stable so context builders do not silently fall back.
   */
  getSkillCatalog() {
    return this.listSkills().map((skill) => ({
      ...skill,
      status: skill.enabled ? "enabled" : "installed",
      availableToLLM: skill.enabled === true,
    }));
  }

  /**
   * Get the combined prompt injection for all active skills.
   * Returns string to append to system prompt, or empty string.
   */
  getSkillPromptInjection() {
    const activeSkills = [];
    for (const [id, skill] of this.skills) {
      if (skill.enabled) {
        activeSkills.push(skill);
      }
    }

    if (activeSkills.length === 0) return "";

    let injection = "\n\n## 🔌 ACTIVE PLUGIN SKILLS\n";
    injection += `> ${activeSkills.length} skill(s) loaded — domain expertise injected below.\n`;
    injection += `> Total context: ${this._countActiveChars().toLocaleString()} / ${this.maxContextChars.toLocaleString()} chars\n\n`;

    for (const skill of activeSkills) {
      injection += `### 🧩 ${skill.name} (v${skill.version})\n`;
      injection += `> by ${skill.author} | ${skill.charCount.toLocaleString()} chars\n\n`;
      injection += skill.content;
      injection += "\n\n---\n\n";
    }

    return injection;
  }

  /**
   * Get context usage stats.
   */
  getContextStats() {
    const activeChars = this._countActiveChars();
    const totalRegistered = this.skills.size;
    const activeCount = this._countActive();

    return {
      usedChars: activeChars,
      maxChars: this.maxContextChars,
      percentUsed: Math.round((activeChars / this.maxContextChars) * 100),
      activeCount,
      totalRegistered,
      maxSlots: this.maxSlots,
      isUnlimited: this.isUnlimited,
    };
  }

  /**
   * Get slot info (backward compat with old API).
   */
  getSlotInfo() {
    const used = this._countActive();
    return {
      used,
      max: this.maxSlots, // 0 = unlimited
      available: this.isUnlimited ? -1 : this.maxSlots - used,
      isUnlimited: this.isUnlimited,
      activeIds: [...this.skills.entries()].filter(([_, s]) => s.enabled).map(([id]) => id),
    };
  }

  // ─── MCP SERVER COMPAT (delegates to mcpManager) ──────────────────────

  async activate(serverId) {
    // Fail CLOSED: with no MCP manager nothing is started, so reporting
    // success would leave the UI showing a server that never activated.
    if (!this.mcpManager) {
      return { success: false, error: "MCP manager unavailable - server not activated" };
    }
    try {
      await this.mcpManager.startServer(serverId);
    } catch (e) {
      return { success: false, error: e.message };
    }
    return { success: true };
  }

  async deactivate(serverId) {
    if (!this.mcpManager) {
      // Nothing is running without a manager, so this is a true no-op.
      return { success: true, noop: true };
    }
    try {
      await this.mcpManager.stopServer(serverId);
    } catch (e) {
      return { success: false, error: e.message };
    }
    return { success: true };
  }

  getAllPlugins() {
    return this.listSkills();
  }

  async unregister(serverId) {
    return this.removeSkill(serverId);
  }

  syncWithMCPManager() {
    /* no-op for file-based skills */
  }

  // ─── INTERNALS ──────────────────────────────────────────────────────

  _countActive() {
    let count = 0;
    for (const [_, s] of this.skills) {
      if (s.enabled) count++;
    }
    return count;
  }

  _countActiveChars() {
    let total = 0;
    for (const [_, s] of this.skills) {
      if (s.enabled) total += s.charCount;
    }
    return total;
  }

  /**
   * Parse a SKILL.md file — YAML frontmatter + markdown body.
   * Supports:
   *   ---
   *   name: My Skill
   *   description: What it does
   *   version: 1.0.0
   *   author: Someone
   *   category: coding
   *   ---
   *   Body content here...
   */
  _parseSkillMd(raw) {
    const result = { name: "", description: "", version: "", author: "", category: "", body: "" };

    // Check for YAML frontmatter
    const fmMatch = raw.match(/^---\s*\n([\s\S]*?)\n---\s*\n([\s\S]*)$/);
    if (fmMatch) {
      const frontmatter = fmMatch[1];
      result.body = fmMatch[2];

      // Parse simple YAML key: value pairs
      for (const line of frontmatter.split("\n")) {
        const kv = line.match(/^(\w+):\s*(.+)$/);
        if (kv) {
          const key = kv[1].toLowerCase();
          const val = kv[2].trim().replace(/^['"]|['"]$/g, "");
          if (key === "name") result.name = val;
          else if (key === "description") result.description = val;
          else if (key === "version") result.version = val;
          else if (key === "author") result.author = val;
          else if (key === "category") result.category = val;
        }
      }
    } else {
      result.body = raw;
    }

    // Fallback: extract name from first # heading
    if (!result.name) {
      const headingMatch = raw.match(/^#\s+(.+)$/m);
      if (headingMatch) result.name = headingMatch[1].trim();
    }

    return result;
  }

  // ─── Persistence ────────────────────────────────────────────────────

  _getStatePath() {
    return path.join(this.configDir, "plugin-slots.json");
  }

  _loadState() {
    try {
      const statePath = this._getStatePath();
      if (_fsExists(statePath)) {
        const data = JSON.parse(_fsReadFile(statePath, "utf8"));

        // Don't restore maxSlots from saved state — edition is determined at runtime
        // if (data.maxSlots) this.maxSlots = data.maxSlots;
        if (data.maxContextChars) this.maxContextChars = data.maxContextChars;

        if (data.skills && typeof data.skills === "object") {
          for (const [id, entry] of Object.entries(data.skills)) {
            this.skills.set(id, entry);
          }
        }

        // Migration: old format had activeSlots/installedPlugins for MCP servers
        // Those are ignored — file-based skills only
      }
    } catch (_) {
      /* fresh start on corrupt state */
    }
  }

  _saveState() {
    try {
      const dir = path.dirname(this._getStatePath());
      if (!_fsExists(dir)) _fsMkdir(dir);

      const data = {
        maxSlots: this.maxSlots,
        maxContextChars: this.maxContextChars,
        skills: Object.fromEntries(this.skills),
        savedAt: Date.now(),
      };

      _fsWriteFile(this._getStatePath(), JSON.stringify(data, null, 2), "utf8");
    } catch (_) {
      /* non-fatal — state will be rebuilt next launch */
    }
  }
}

module.exports = { PluginSlotManager };
