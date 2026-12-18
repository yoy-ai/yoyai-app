const logger = require('../../runtime/logger.js');
// ============================================
// YOYAI Desktop Chat Adapter
// Phase 1: Core Communication Infrastructure
// ============================================

const { ChannelAdapter } = require("./base");
const { BrowserWindow } = require("electron");

class DesktopAdapter extends ChannelAdapter {
  constructor() {
    super("desktop");
    this.enabled = true; // Desktop is always enabled
    this.messageCallback = null;
  }

  // Initialize - desktop is always available
  async init(config = {}) {
    this.enabled = true;
    logger.debug("[Adapter:Desktop] Initialized (always-on)");
  }

  // Send message to desktop UI (called from router when broadcasting)
  async send(message, metadata) {
    const safeText =
      typeof message === "string"
        ? message
        : message && typeof message === "object" && "text" in message
          ? String(message.text || "")
          : String(message ?? "");
    // This sends to the Electron renderer process via webContents
    logger.debug(`[Adapter:Desktop] Sending to UI: "${safeText.substring(0, 50)}..."`);

    try {
      // Get all windows
      const windows = BrowserWindow.getAllWindows();

      if (windows.length > 0) {
        // Send to the main window
        const mainWindow = windows[0];

        // Send via IPC to renderer - use 'new-chat' which is what preload listens for
        mainWindow.webContents.send("new-chat", {
          id: Date.now(),
          text: safeText,
          channel: "desktop",
          sender: "AI",
          timestamp: Date.now(),
          isAI: true,
        });

        logger.debug("[Adapter:Desktop] Message sent to renderer via IPC");
      } else {
        logger.debug("[Adapter:Desktop] No window available");
      }
    } catch (e) {
      console.error("[Adapter:Desktop] Send error:", e.message);
    }

    return {
      id: Date.now(),
      text: safeText,
      channel: "desktop",
      timestamp: Date.now(),
    };
  }

  // Normalize message from desktop chat
  normalize(rawMessage) {
    return {
      id: rawMessage.id || Date.now(),
      text: rawMessage.text || rawMessage.content || "",
      userId: "local-user",
      chatId: "desktop",
      channel: "desktop",
      timestamp: rawMessage.timestamp || Date.now(),
      metadata: rawMessage,
    };
  }

  // Set callback for incoming messages (from renderer)
  setMessageCallback(callback) {
    this.messageCallback = callback;
  }

  // Called when user sends message from desktop UI
  async onUserMessage(messageText) {
    const normalized = this.normalize({
      text: messageText,
      timestamp: Date.now(),
    });

    if (this.messageCallback) {
      await this.messageCallback(normalized);
    }

    return normalized;
  }

  // Desktop doesn't need polling - messages come via IPC
  async startPolling(onMessage) {
    // Not needed for desktop
    logger.debug("[Adapter:Desktop] Using IPC instead of polling");
  }

  // Send to desktop UI (for AI responses)
  // This is called by the router after AI processes the message
  async sendToUI(messageData) {
    // The actual UI update is handled in main.js
    return messageData;
  }
}

// Export
module.exports = { DesktopAdapter };
