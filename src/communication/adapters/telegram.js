const logger = require('../../runtime/logger.js');
// ============================================
// YOYAI Telegram Adapter
// Phase 1: Core Communication Infrastructure
// ============================================

const { ChannelAdapter } = require("./base");

class TelegramAdapter extends ChannelAdapter {
  constructor() {
    super("telegram");
    this.botToken = null;
    this.chatId = null;
    this.pollOffset = null;
    this.pollInterval = null;
  }

  // Initialize with config
  async init(config) {
    await super.init(config);
    this.botToken = config.botToken;
    this.chatId = config.chatId;
    this.enabled = config.enabled !== false && !!this.botToken;

    if (this.enabled) {
      logger.debug(`[Adapter:Telegram] Ready with bot token: ${this.botToken?.substring(0, 10)}...`);
    }
  }

  // Send message via Telegram
  async send(message, { chatId, messageId }) {
    if (!this.botToken) {
      throw new Error("Telegram bot token not configured");
    }

    const targetChatId = chatId || this.chatId;
    if (!targetChatId) {
      throw new Error("No chat ID specified");
    }

    const url = `https://api.telegram.org/bot${this.botToken}/sendMessage`;

    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: targetChatId,
        text: message,
        parse_mode: "Markdown",
        reply_to_message_id: messageId,
      }),
      signal: AbortSignal.timeout(30000), // [PASS3-02E] user-visible send
    });

    const data = await response.json();

    if (!data.ok) {
      throw new Error(`Telegram API error: ${data.description}`);
    }

    logger.debug(`[Adapter:Telegram] Message sent to ${targetChatId}`);
    return data.result;
  }

  // Normalize Telegram message to standard format
  normalize(rawMessage) {
    const msg = rawMessage.message || rawMessage;

    return {
      id: msg.message_id,
      text: msg.text,
      userId: msg.from?.id,
      chatId: msg.chat?.id,
      channel: "telegram",
      timestamp: msg.date * 1000,
      metadata: msg,
    };
  }

  // Start polling for new messages
  startPolling(onMessage) {
    if (!this.botToken) {
      logger.debug("[Adapter:Telegram] No bot token, skipping polling");
      return;
    }

    logger.debug("[Adapter:Telegram] Starting polling...");

    this.pollInterval = setInterval(async () => {
      try {
        await this.poll(onMessage);
      } catch (e) {
        logger.debug("[Adapter:Telegram] Poll error:", e.message);
      }
    }, 3000); // Poll every 3 seconds
  }

  // Stop polling
  stopPolling() {
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
      logger.debug("[Adapter:Telegram] Polling stopped");
    }
  }

  // Poll for updates
  async poll(onMessage) {
    let url = `https://api.telegram.org/bot${this.botToken}/getUpdates?timeout=10`;

    if (this.pollOffset) {
      url += `&offset=${this.pollOffset}`;
    }

    const response = await fetch(url, { signal: AbortSignal.timeout(25000) }); // [PASS3-02E] server holds 10s; 25s leaves margin
    const data = await response.json();

    if (!data.ok) {
      logger.debug("[Adapter:Telegram] Poll error:", data.description);
      return;
    }

    if (data.result && data.result.length > 0) {
      // Get highest offset
      let maxOffset = 0;

      for (const update of data.result) {
        if (update.update_id > maxOffset) {
          maxOffset = update.update_id;
        }

        // Only process messages (not from bot)
        if (update.message?.text && update.message.from && !update.message.from.is_bot) {
          // SENDER-GATE (2026-10-08): only the registered owner's chat is processed
          const _gateChatId = String(update.message.chat?.id ?? "");
          if (this.chatId && _gateChatId !== String(this.chatId)) {
            logger.info(`[Adapter:Telegram] SENDER-GATE: dropped unauthorized chat ${_gateChatId}`);
            continue;
          }

          const normalized = this.normalize(update);
          logger.debug(`[Adapter:Telegram] Received: "${normalized.text}"`);

          if (onMessage) {
            await onMessage(normalized);
          }
        }
      }

      // Update offset
      if (maxOffset > 0) {
        this.pollOffset = maxOffset + 1;
      }
    }
  }

  // Send photo
  async sendPhoto(photoUrl, caption, { chatId }) {
    const targetChatId = chatId || this.chatId;

    const url = `https://api.telegram.org/bot${this.botToken}/sendPhoto`;

    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: targetChatId,
        photo: photoUrl,
        caption: caption,
      }),
      signal: AbortSignal.timeout(30000), // [PASS3-02E] user-visible send
    });

    const data = await response.json();

    if (!data.ok) {
      throw new Error(`Telegram API error: ${data.description}`);
    }

    return data.result;
  }

  // Called when settings change
  async onSettingsChanged(newSettings) {
    logger.debug("[Adapter:Telegram] Settings updated");
    // Could reload bot token if it changed in settings
  }
}

// Export
module.exports = { TelegramAdapter };
