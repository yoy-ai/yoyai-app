const logger = require('../../runtime/logger.js');
// ============================================
// YOYAI Channel Adapter Registry
// Phase 1: Core Communication Infrastructure
// ============================================

const { ChannelAdapter } = require("./base");
const { TelegramAdapter } = require("./telegram");
const { DesktopAdapter } = require("./desktop");

// Import main.js functions (circular dependency handling)
let loadConfig, chatWithAI;

function initRouterHelpers(configFn, aiFn) {
  loadConfig = configFn;
  chatWithAI = aiFn;
}

class AdapterRegistry {
  constructor() {
    this.adapters = {};
    this.config = null;
  }

  // Initialize all adapters based on config
  async init(config) {
    this.config = config;
    logger.debug("[Registry] Initializing channel adapters...");

    // Desktop adapter - always enabled
    const desktopAdapter = new DesktopAdapter();
    await desktopAdapter.init({});
    this.adapters.desktop = desktopAdapter;
    logger.debug("[Registry] Desktop adapter ready");

    // Telegram adapter — intentionally skipped here.
    // Telegram polling + sending is owned exclusively by TelegramHandler in
    // chatroom/telegram.js (initialised via initChatroomRelay in main.js).
    // Creating a second TelegramAdapter in this registry causes 409 Conflict
    // errors when both attempt getUpdates on the same bot token simultaneously,
    // and duplicate AI responses because both paths process the same message.
    // If future architecture moves Telegram to this adapter layer, remove
    // TelegramHandler from initChatroomRelay at the same time.
    // logger.debug("[Registry] Telegram managed by TelegramHandler — skipped in AdapterRegistry");

    logger.debug("[Registry] Adapter initialization complete");
    logger.debug(`[Registry] Active adapters: ${Object.keys(this.adapters).join(", ")}`);
  }

  // Get adapter by name
  get(name) {
    return this.adapters[name];
  }

  // Get all adapters
  getAll() {
    return this.adapters;
  }

  // Get enabled adapters
  getEnabled() {
    const enabled = {};
    for (const [name, adapter] of Object.entries(this.adapters)) {
      if (adapter.isEnabled()) {
        enabled[name] = adapter;
      }
    }
    return enabled;
  }

  // Start polling for all enabled adapters
  startAllPolling(messageHandler) {
    for (const [name, adapter] of Object.entries(this.adapters)) {
      if (adapter.isEnabled() && adapter.startPolling) {
        try {
          adapter.startPolling(async (normalizedMessage) => {
            // Route through message handler
            if (messageHandler) {
              await messageHandler(name, normalizedMessage);
            }
          });
          logger.debug(`[Registry] Started polling: ${name}`);
        } catch (e) {
          logger.debug(`[Registry] ${name} polling error:`, e.message);
        }
      }
    }
  }

  // Stop all polling
  stopAllPolling() {
    for (const adapter of Object.values(this.adapters)) {
      if (adapter.stopPolling) {
        adapter.stopPolling();
      }
    }
    logger.debug("[Registry] All polling stopped");
  }

  // Register new adapter dynamically
  register(name, adapter) {
    this.adapters[name] = adapter;
    logger.debug(`[Registry] Registered new adapter: ${name}`);
  }

  // Update adapter config
  async updateConfig(channelName, newConfig) {
    const adapter = this.adapters[channelName];
    if (adapter) {
      await adapter.init(newConfig);
      logger.debug(`[Registry] Updated config for: ${channelName}`);
    }
  }

  // Get status of all adapters
  getStatus() {
    const status = {};
    for (const [name, adapter] of Object.entries(this.adapters)) {
      status[name] = {
        enabled: adapter.isEnabled(),
        name: adapter.getName(),
      };
    }
    return status;
  }
}

// Export singleton
const registry = new AdapterRegistry();
module.exports = { AdapterRegistry, registry, initRouterHelpers };
