const logger = require('../runtime/logger.js');
// ============================================
// YOYAI Communication System - Main Entry
// ============================================

const { MessageRouter } = require("./router");
const { UnifiedHistory } = require("./history");
const { UnifiedSettings } = require("./settings");
const { AdapterRegistry, registry } = require("./adapters");

// Communication System class
class CommunicationSystem {
  constructor() {
    this.router = null;
    this.initialized = false;
  }

  async init(config, aiProcessor) {
    logger.debug("[CommSystem] Initializing YOYAI Communication System...");
    try {
      this.router = new MessageRouter();
      await this.router.init();
      this.router.setAIProcessor(aiProcessor);
      await registry.init(config);
      const adapters = registry.getAll();
      for (const [name, adapter] of Object.entries(adapters)) {
        this.router.registerAdapter(name, adapter);
      }
      registry.startAllPolling(async (channel, normalizedMessage) => {
        await this.router.receiveMessage(channel, normalizedMessage);
      });
      this.initialized = true;
      logger.debug("[CommSystem] ✅ Communication System ready!");
      return { success: true };
    } catch (e) {
      console.error("[CommSystem] ❌ Initialization failed:", e);
      return { success: false, error: e.message };
    }
  }

  getRouter() {
    return this.router;
  }
  getRegistry() {
    return registry;
  }

  async sendToChannel(channel, message, metadata = {}) {
    if (!this.router) return { success: false, error: "System not initialized" };
    return await this.router.sendToChannel(channel, message, metadata);
  }

  async broadcast(message) {
    if (!this.router) return { success: false, error: "System not initialized" };
    return await this.router.broadcast(message);
  }

  getHistory(options = {}) {
    if (!this.router) return [];
    return this.router.getHistory(options);
  }

  searchHistory(query) {
    if (!this.router) return [];
    return this.router.searchHistory(query);
  }

  getSettings() {
    if (!this.router) return {};
    return this.router.getSettings();
  }

  updateSettings(newSettings) {
    if (!this.router) return { success: false, error: "System not initialized" };
    return this.router.updateSettings(newSettings);
  }

  getStatus() {
    return registry.getStatus();
  }

  shutdown() {
    registry.stopAllPolling();
    logger.debug("[CommSystem] Shutdown complete");
  }
}

// Export all
const commSystem = new CommunicationSystem();
module.exports = {
  MessageRouter,
  UnifiedHistory,
  UnifiedSettings,
  AdapterRegistry,
  registry,
  CommunicationSystem,
  commSystem,
};
