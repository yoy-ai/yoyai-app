// ============================================
// YOYAI Unified Settings Engine
// Phase 1: Core Communication Infrastructure
// ============================================

const fs = require("fs");
const path = require("path");
const logger = require("../runtime/logger.js");
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write");

// Cross-platform config path: APPDATA on Windows, ~/YOY/ on Mac/Linux
const CONFIG_FILE = process.env.APPDATA
  ? path.join(process.env.APPDATA, "yoyai", "config.json")
  : path.join(require("os").homedir(), "YOY", "config.json");

class UnifiedSettings {
  constructor() {
    this.config = {};
    this.listeners = [];
    this.configPath = null; // per-instance path (set via setConfigPath); falls back to legacy CONFIG_FILE
  }

  // Allow main.js to set the correct per-instance config path (HQ builds).
  // Prevents writes to the legacy hardcoded ~/YOY/config.json path.
  setConfigPath(filePath) {
    if (filePath && typeof filePath === "string") {
      this.configPath = filePath;
      logger.debug("[Settings] Config path set: " + filePath);
    }
    return this;
  }

  // Load config from single source
  // Accepts an optional pre-loaded config (e.g. from main.js loadConfig()) to avoid
  // using the legacy hardcoded path which is wrong for HQ builds.
  load(existingConfig = null) {
    try {
      // Prefer pre-loaded config if provided (HQ builds pass their correct config here)
      if (existingConfig && typeof existingConfig === "object" && Object.keys(existingConfig).length > 0) {
        this.config = existingConfig;
        logger.debug("[Settings] Unified config loaded (from main config)");
        return this.config;
      }
      if (fs.existsSync(CONFIG_FILE)) {
        const data = fs.readFileSync(CONFIG_FILE, "utf8");
        this.config = JSON.parse(data);
        logger.debug("[Settings] Unified config loaded");
      } else {
        logger.debug("[Settings] No config file, using defaults");
        this.config = this.getDefaults();
      }
    } catch (e) {
      logger.debug("[Settings] Error loading config:", e.message);
      this.config = this.getDefaults();
    }
    return this.config;
  }

  // Save config - changes propagate to all channels
  // Writes to per-instance configPath (set via setConfigPath) — falls back to legacy path only if unset.
  save(newSettings = {}, filePath = null) {
    try {
      const targetPath = filePath || this.configPath || CONFIG_FILE;
      this.config = { ...this.config, ...newSettings };
      // Atomic owner: unique temp, mkdir, and temp cleanup all live in atomic-write.js.
      writeJsonAtomicSync(targetPath, this.config);
      logger.debug("[Settings] Config saved to " + targetPath);

      // Notify listeners (adapters) of changes
      this.notifyListeners();
      return { success: true };
    } catch (e) {
      logger.debug("[Settings] Error saving config:", e.message);
      return { success: false, error: e.message };
    }
  }

  // Get all settings as unified object
  get() {
    const primaryApiEntry = Array.isArray(this.config.apiKeys)
      ? this.config.apiKeys.find((k) => k?.key && k.provider && k.model) || this.config.apiKeys.find((k) => k?.key)
      : null;

    return {
      // AI Settings
      ai: {
        provider: this.config.aiProvider || primaryApiEntry?.provider || null,
        model: this.config.aiModel || primaryApiEntry?.model || null,
        routing: this.config.aiRouting || { mode: "auto" },
        temperature: this.config.temperature || 0.7,
        maxTokens: this.config.maxTokens || 4096,
      },

      // Personality - KEY: applies to ALL channels
      personality: {
        aiName: this.config.aiName || "YOY AI",
        masterName: this.config.masterName || "User",
        gender: this.config.gender || "neutral",
        behavior: this.config.behavior || "helpful",
        responseLength: this.config.responseLength || "medium",
        humor: this.config.humor || "light",
        emoji: this.config.emoji || "normal",
        questions: this.config.questions || "sometimes",
        customInstructions: this.config.customInstructions || "",
      },

      // Security
      security: this.config.security || {
        shell: true,
        fileAccess: true,
        powerMode: "standard", // FIX P21-012 (Boss sign-off 2026-11-01): was unlocked — security-gate treats it as allow-all BEFORE per-permission flags; security-config-handlers already defaulted standard
      },

      // Memory
      memory: this.config.memory || {
        enabled: true,
        contextWindow: 10,
      },

      // Channels configuration
      channels: this.config.channels || {},
    };
  }

  // Get system prompt - used by ALL channel handlers
  getSystemPrompt() {
    const p = this.get().personality;
    let prompt = `You are ${p.aiName}.`;

    if (p.customInstructions) {
      prompt += ` ${p.customInstructions}`;
    }

    // Add behavior settings
    if (p.responseLength === "short") {
      prompt += " Give brief, to-the-point answers.";
    } else if (p.responseLength === "long") {
      prompt += " Provide comprehensive, detailed responses.";
    }

    if (p.humor === "none") {
      prompt += " Do not use humor.";
    }

    if (p.emoji === "off") {
      prompt += " Do not use emojis.";
    }

    return prompt;
  }

  // Get master name
  getMasterName() {
    return this.get().personality.masterName || "User";
  }

  // Get AI name
  getAiName() {
    return this.get().personality.aiName || "YOY AI";
  }

  // Get channel config
  getChannelConfig(channelName) {
    return this.config.channels?.[channelName] || this.config.channel;
  }

  // Check if channel is enabled
  isChannelEnabled(channelName) {
    const ch = this.getChannelConfig(channelName);
    return ch?.enabled !== false;
  }

  // Subscribe to settings changes
  onChange(callback) {
    this.listeners.push(callback);
  }

  // Notify all listeners
  notifyListeners() {
    for (const callback of this.listeners) {
      try {
        callback(this.get());
      } catch (e) {
        logger.debug("[Settings] Listener error:", e.message);
      }
    }
  }

  // Default configuration
  getDefaults() {
    return {
      aiProvider: null,
      aiModel: null,
      temperature: 0.7,
      aiName: "YOY AI",
      masterName: "User",
      customInstructions: "",
      responseLength: "medium",
      humor: "light",
      emoji: "normal",
      security: {
        shell: true,
        fileAccess: true,
        powerMode: "standard", // FIX P21-012 (Boss sign-off 2026-11-01): was unlocked — security-gate treats it as allow-all BEFORE per-permission flags; security-config-handlers already defaulted standard
      },
      memory: {
        enabled: true,
        contextWindow: 10,
      },
      channels: {},
    };
  }
}

// Export singleton
module.exports = { UnifiedSettings };
