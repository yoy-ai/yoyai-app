const logger = require('../runtime/logger.js');
// ============================================
// YOYAI Message Router - Central Brain
// Phase 1: Core Communication Infrastructure
// ============================================

const { UnifiedSettings } = require("./settings");
const { UnifiedHistory } = require("./history");

class MessageRouter {
  constructor() {
    this.settings = new UnifiedSettings();
    this.history = new UnifiedHistory();
    this.memorySystem = null; // NEW: Connect to Memory System
    this.adapters = {};
    this.aiProcessFn = null; // Function to process with AI
  }

  // Set Memory System - CRITICAL for AI identity from SOUL.md
  setMemorySystem(memSystem) {
    this.memorySystem = memSystem;
    logger.debug("[Router] Memory System connected");
  }

  // Initialize the router
  async init() {
    logger.debug("[Router] Initializing Message Router...");

    // Load settings
    this.settings.load();
    logger.debug("[Router] Settings loaded");

    // Initialize history
    this.history.init();
    logger.debug("[Router] History initialized");

    // Subscribe to settings changes
    this.settings.onChange((newConfig) => {
      logger.debug("[Router] Settings changed, notifying adapters");
    });

    logger.debug("[Router] Ready!");
  }

  // Register a channel adapter
  registerAdapter(name, adapter) {
    this.adapters[name] = adapter;
    logger.debug(`[Router] Registered adapter: ${name}`);
  }

  // Set AI processing function
  setAIProcessor(fn) {
    this.aiProcessFn = fn;
    logger.debug("[Router] AI processor set");
  }

  // ── Topic isolation helpers (Wave 2) ────────────────────────────────────
  // Remote-control model: remote channels share ONE active topic with
  // desktop. Bindings let a channel be pinned to a topic explicitly.
  bindChannelToTopic(channel, topicId) {
    if (!this._channelTopicBindings) this._channelTopicBindings = {};
    if (topicId === null || topicId === undefined) {
      delete this._channelTopicBindings[channel];
    } else {
      this._channelTopicBindings[channel] = topicId;
    }
  }

  getChannelTopicBinding(channel) {
    return this._channelTopicBindings?.[channel] || null;
  }

  // Active topic comes from the live relay (source of truth for the
  // remote-control model). Router falls back to "home" if relay not present.
  getActiveTopicId() {
    const relay = global.chatroomRelay || global.yoyRelay;
    const active = relay?._activeTopicId;
    return active || null;
  }

  // Main entry point for ALL messages
  async receiveMessage(channel, rawMessage) {
    logger.debug(`[Router] Message received from ${channel}`);

    const startTime = Date.now();

    try {
      // Step 1: Normalize message (convert to standard format)
      const normalized = await this.normalizeMessage(rawMessage, channel);
      logger.debug(`[Router] Normalized: "${normalized.text.substring(0, 50)}..."`);

      // Step 1b: BROADCAST user message to ALL channels (UNIFIED CHATROOM)
      // This makes user messages appear on Desktop + Telegram
      for (const [channelName, adapter] of Object.entries(this.adapters)) {
        if (!adapter || channelName === channel) continue; // Don't send back to source
        try {
          // For desktop-origin QA/local messages, avoid pushing synthetic user echoes into external channels.
          if (channel === "desktop" && channelName !== "desktop") continue;
          // Wrap user message as a system message for display
          await adapter.send(`[User (${channel})]: ${normalized.text}`, {});
        } catch (e) {
          console.error(`[Router] User msg broadcast error (${channelName}):`, e.message);
        }
      }

      // Step 2: Build unified context
      const context = await this.buildContext(normalized);

      // Step 3: Process with AI
      const response = await this.processWithAI(normalized.text, context);
      const processingTime = Date.now() - startTime;

      // Step 4: Send AI response back to ALL channels
      await this.sendResponse(channel, response, normalized);

      // Step 5: Store in unified history
      this.history.store(normalized.text, response, channel, {
        messageId: normalized.id,
        userId: normalized.userId,
        chatId: normalized.chatId,
        aiName: this.settings.getAiName(),
        model: this.settings.get().ai.model,
        provider: this.settings.get().ai.provider,
        processingTime,
        topicId: context.topicId, // Wave 2: store under the resolved topic
      });

      logger.debug(`[Router] Completed in ${processingTime}ms`);
      return { success: true, response };
    } catch (e) {
      console.error(`[Router] Error:`, e.message);
      return { success: false, error: e.message };
    }
  }

  // Convert channel-specific message to standard format
  async normalizeMessage(rawMessage, channel) {
    const adapter = this.adapters[channel];

    if (adapter?.normalize) {
      return await adapter.normalize(rawMessage);
    }

    // Default normalization
    return {
      id: rawMessage.id || rawMessage.message_id || Date.now(),
      text: rawMessage.text || rawMessage.content || "",
      userId: rawMessage.from?.id || rawMessage.author?.id || rawMessage.userId,
      chatId: rawMessage.chat?.id || rawMessage.channel_id || rawMessage.chatId,
      channel: channel,
      timestamp: rawMessage.date * 1000 || rawMessage.timestamp || Date.now(),
      metadata: rawMessage,
    };
  }

  // Build unified context from all sources
  async buildContext(message) {
    const config = this.settings.get();

    // TOPIC ISOLATION (Wave 2): context must NEVER mix topics. Resolve the
    // topic this message belongs to, then pull history from that topic ONLY.
    // Precedence: explicit binding on the message → channel's bound topic →
    // active topic (remote-control model: remote channels share ONE active
    // topic with desktop) → "home".
    const topicId =
      (message && (message.topicId || message._boundTopicId)) ||
      this.getChannelTopicBinding(message?.channel) ||
      this.getActiveTopicId() ||
      "home";

    // Get recent conversation context from history — TOPIC-SCOPED, not global soup.
    // Legacy entries (topicId === null) are excluded from context once ANY
    // scoped entries exist for the topic; if a topic only has legacy entries,
    // we fall back to the most recent ones so brand-new topics still get context.
    const historyContext = this.history.getContextForAI(config.memory.contextWindow || 5, topicId);

    return {
      // From unified settings - applies to ALL channels
      personality: config.personality,
      ai: config.ai,
      security: config.security,

      // From history
      historyContext: historyContext,

      // Channel info
      channel: message.channel,

      // Topic binding — downstream (relays, memory system) can see which
      // topic this exchange was resolved to.
      topicId,
    };
  }

  // Process message with AI
  async processWithAI(text, context) {
    if (!this.aiProcessFn) {
      logger.debug("[Router] No AI processor set, using fallback");
      return "AI not configured. Please set up your API key in Settings.";
    }

    // CRITICAL: Load AI identity from SOUL.md via Memory System
    let systemPrompt;
    if (this.memorySystem?.generateSystemPrompt) {
      systemPrompt = this.memorySystem.generateSystemPrompt();
      logger.debug("[Router] Using SOUL.md for AI identity");
    } else {
      // Fallback to settings if memory system not available
      systemPrompt = this.settings.getSystemPrompt();
      logger.debug("[Router] WARNING: Using fallback settings (no SOUL.md)");
    }

    // Add conversation history context
    const fullSystemPrompt = systemPrompt + context.historyContext;

    try {
      const result = await this.aiProcessFn(text, fullSystemPrompt, context.ai);
      if (typeof result === "string") return result;
      if (result && typeof result === "object") {
        if (typeof result.response === "string" && result.response) return result.response;
        if (typeof result.error === "string" && result.error) return result.error;
        if (typeof result.message === "string" && result.message) return result.message;
        try {
          return JSON.stringify(result);
        } catch(_){if(global.YOY_DEBUG)console.warn('[catch]',_?.message?_.message:String(_).slice(0,80))}
      }
      return String(result ?? "No response");
    } catch (e) {
      console.error("[Router] AI error:", e.message);
      return "Sorry, I encountered an error processing your request.";
    }
  }

  // Route response back to ALL channels (UNIFIED CHATROOM)
  // This makes all channels see the same conversation
  async sendResponse(channel, response, originalMessage) {
    // Broadcast to ALL connected channels
    for (const [channelName, adapter] of Object.entries(this.adapters)) {
      if (!adapter) continue;

      try {
        if (channel === "desktop" && channelName !== "desktop") continue;
        await adapter.send(response, {
          chatId: originalMessage?.chatId,
          messageId: originalMessage?.id,
          userId: originalMessage?.userId,
        });
        logger.debug(`[Router] Response broadcast to ${channelName}`);
      } catch (e) {
        console.error(`[Router] Send error (${channelName}):`, e.message);
      }
    }

    return { success: true };
  }

  // Send message to specific channel
  async sendToChannel(channel, message, metadata = {}) {
    const adapter = this.adapters[channel];

    if (!adapter) {
      return { success: false, error: "Channel not found" };
    }

    try {
      await adapter.send(message, metadata);
      return { success: true };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  // Broadcast to all enabled channels
  async broadcast(message) {
    const results = {};

    for (const [name, adapter] of Object.entries(this.adapters)) {
      if (this.settings.isChannelEnabled(name)) {
        try {
          await adapter.send(message, {});
          results[name] = { success: true };
        } catch (e) {
          results[name] = { success: false, error: e.message };
        }
      }
    }

    return results;
  }

  // Get history for display
  getHistory(options = {}) {
    if (options.channel) {
      return this.history.getByChannel(options.channel, options.limit);
    }
    return this.history.getRecent(options.limit);
  }

  // Search history
  searchHistory(query) {
    return this.history.search(query);
  }

  // Get settings
  getSettings() {
    return this.settings.get();
  }

  // Update settings
  updateSettings(newSettings) {
    return this.settings.save(newSettings);
  }
}

// Export
module.exports = { MessageRouter };
