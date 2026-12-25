const logger = require("../../runtime/logger.js");
// ============================================
// YOYAI Base Channel Adapter
// Phase 1: Core Communication Infrastructure
// ============================================

class ChannelAdapter {
  constructor(name) {
    this.name = name;
    this.config = {};
    this.enabled = false;
  }

  // Initialize adapter with config
  async init(config) {
    this.config = config;
    this.enabled = config.enabled !== false;
    logger.debug(`[Adapter:${this.name}] Initialized, enabled: ${this.enabled}`);
  }

  // Send message TO user via this channel
  async send(message, metadata) {
    throw new Error(`${this.name} adapter: send() not implemented`);
  }

  // Receive message FROM user - normalize to standard format
  async receive(rawMessage) {
    throw new Error(`${this.name} adapter: receive() not implemented`);
  }

  // Convert channel-specific message to standard format (default)
  normalize(rawMessage) {
    return {
      id: rawMessage.id || rawMessage.message_id || Date.now(),
      text: rawMessage.text || rawMessage.content || "",
      userId: rawMessage.from?.id || rawMessage.author?.id || rawMessage.userId,
      chatId: rawMessage.chat?.id || rawMessage.channel_id || rawMessage.chatId,
      channel: this.name,
      timestamp: rawMessage.date * 1000 || rawMessage.timestamp || Date.now(),
      metadata: rawMessage,
    };
  }

  // Called when global settings change
  async onSettingsChanged(newSettings) {
    logger.debug(`${this.name} adapter: Settings updated`);
    // Can override to reload API keys, update behavior, etc.
  }

  // Does this channel render interactive cards (inline buttons)?
  // Channels that cannot degrade to a numbered plain-text card instead — see
  // src/communication/card-fallback.js. Default: only senders that implement
  // sendWithKeyboard (Telegram today) can render a native card.
  supportsCards() {
    return typeof this.sendWithKeyboard === "function";
  }

  // Check if adapter is enabled
  isEnabled() {
    return this.enabled;
  }

  // Get adapter name
  getName() {
    return this.name;
  }
}

// Export
module.exports = { ChannelAdapter };
