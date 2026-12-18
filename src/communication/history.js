// ============================================
// YOYAI Unified History Store
// Phase 1: Core Communication Infrastructure
// ============================================

const fs = require("fs");
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write.js");
const path = require("path");
const logger = require('../runtime/logger.js');

// Cross-platform history path: APPDATA on Windows, ~/YOY/ on Mac/Linux
const HISTORY_FILE = process.env.APPDATA
  ? path.join(process.env.APPDATA, "yoyai", "conversations.json")
  : path.join(require("os").homedir(), "YOY", "conversations.json");

class UnifiedHistory {
  constructor() {
    this.conversations = [];
  }

  // Initialize - load existing conversations
  init() {
    try {
      if (fs.existsSync(HISTORY_FILE)) {
        const data = fs.readFileSync(HISTORY_FILE, "utf8");
        this.conversations = JSON.parse(data);
        logger.debug(`[History] Loaded ${this.conversations.length} conversations`);
      } else {
        logger.debug("[History] No history file, starting fresh");
        this.conversations = [];
      }
    } catch (e) {
      logger.debug("[History] Error loading:", e.message);
      this.conversations = [];
    }
  }

  // Save to file
  save() {
    try {
      const dir = path.dirname(HISTORY_FILE);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      writeJsonAtomicSync(HISTORY_FILE, this.conversations); // batch144: conversations.json tmp+rename WITH bounded EPERM/EBUSY retry
    } catch (e) {
      logger.debug("[History] Error saving:", e.message);
    }
  }

  // Store message from ANY channel
  store(message, response, channel, metadata = {}) {
    const entry = {
      id: this.generateId(),
      timestamp: Date.now(),

      // The conversation
      userMessage: message,
      aiMessage: response,

      // Source channel - KEY for tracking
      channel: channel, // "telegram" | "discord" | "desktop"
      channelMessageId: metadata.messageId,
      userId: metadata.userId,
      chatId: metadata.chatId,

      // AI context at time
      aiName: metadata.aiName,
      model: metadata.model,
      provider: metadata.provider,

      // For memory/learning
      topics: this.extractTopics(message),
      // Topic isolation (Wave 2): persist which topic this exchange belongs to.
      // null = unscoped (legacy entries) — context builder NEVER mixes topics.
      topicId: metadata.topicId || null,
      importance: this.assessImportance(message, response),
      tags: metadata.tags || [],

      // Metadata
      processingTime: metadata.processingTime || 0,
    };

    this.conversations.push(entry);

    // Keep only last 10000 conversations to prevent file bloat
    if (this.conversations.length > 10000) {
      this.conversations = this.conversations.slice(-10000);
    }

    this.save();
    logger.debug(`[History] Stored: ${channel} -> "${message.substring(0, 30)}..."`);

    return entry;
  }

  // Get recent conversations (from ALL channels)
  getRecent(limit = 10) {
    return this.conversations.sort((a, b) => b.timestamp - a.timestamp).slice(0, limit);
  }

  // Get conversations from specific channel
  getByChannel(channel, limit = 50) {
    return this.conversations
      .filter((c) => c.channel === channel)
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, limit);
  }

  // Get conversations within time range
  getByTimeRange(startTime, endTime) {
    return this.conversations
      .filter((c) => c.timestamp >= startTime && c.timestamp <= endTime)
      .sort((a, b) => b.timestamp - a.timestamp);
  }

  // Search across ALL channels
  search(query) {
    const q = query.toLowerCase();
    return this.conversations.filter(
      (c) => c.userMessage?.toLowerCase().includes(q) || c.aiMessage?.toLowerCase().includes(q),
    );
  }

  // Get context for AI (recent messages from all channels)
  // TOPIC-SCOPED (Wave 2): when topicId is provided, ONLY entries from that
  // topic are included. Legacy entries (no topicId) are used as fallback only
  // if the topic has no scoped entries at all (brand-new topic on old data).
  getContextForAI(limit = 5, topicId = null) {
    let recent;
    if (topicId) {
      const scoped = this.conversations.filter((c) => c.topicId === topicId);
      if (scoped.length > 0) {
        recent = scoped.sort((a, b) => b.timestamp - a.timestamp).slice(0, limit);
      } else {
        // Topic exists but all its entries are legacy (pre-Wave-2) — fall back
        // to most recent unscoped entries rather than nothing.
        const legacy = this.conversations.filter((c) => !c.topicId);
        if (legacy.length === 0) return "";
        recent = legacy.sort((a, b) => b.timestamp - a.timestamp).slice(0, limit);
      }
    } else {
      recent = this.getRecent(limit);
    }

    if (recent.length === 0) {
      return "";
    }

    // Format for AI context
    let context = "\n\nRecent conversation context:\n";
    for (const conv of recent) {
      const time = new Date(conv.timestamp).toLocaleString();
      const source = conv.channel || "unknown";
      context += `[${source} at ${time}]\n`;
      context += `User: ${conv.userMessage}\n`;
      context += `AI: ${conv.aiMessage}\n\n`;
    }

    return context;
  }

  // Get conversation count by channel
  getStats() {
    const stats = {};
    for (const conv of this.conversations) {
      const ch = conv.channel || "unknown";
      stats[ch] = (stats[ch] || 0) + 1;
    }
    return stats;
  }

  // Extract topics from message (simple keyword detection)
  extractTopics(message) {
    const topics = [];
    const text = message.toLowerCase();

    const keywords = {
      coding: ["code", "programming", "javascript", "python", "function"],
      business: ["business", "sales", "revenue", "customer", "project"],
      stonework: ["marble", "stone", "kitchen", "bench", "benchtop"],
      construction: ["construction", "building", "joinery", "project"],
      yoyai: ["yoyai", "ai", "chatbot", "assistant"],
      file: ["file", "folder", "document", "open", "save"],
      web: ["search", "web", "internet", "google", "browse"],
    };

    for (const [topic, words] of Object.entries(keywords)) {
      if (words.some((w) => text.includes(w))) {
        topics.push(topic);
      }
    }

    return topics;
  }

  // Simple importance assessment
  assessImportance(message, response) {
    let score = 0.3; // base importance

    // Boss requests are important
    if (
      message.toLowerCase().includes("remember") ||
      message.toLowerCase().includes("important") ||
      message.toLowerCase().includes("don't forget") ||
      /記住|緊記|唔好忘記|重要|记住|别忘|不要忘/.test(message)
    ) {
      score = 0.8;
    }

    // Long conversations might be important
    if (message.length > 200 || (response && response.length > 200)) {
      score = Math.min(0.9, score + 0.2);
    }

    return score;
  }

  // Generate unique ID
  generateId() {
    return "conv_" + Date.now() + "_" + Math.random().toString(36).substr(2, 9);
  }

  // Export all conversations
  export() {
    return this.conversations;
  }

  // Clear history (with confirmation)
  clear() {
    this.conversations = [];
    this.save();
    logger.debug("[History] Cleared all conversations");
  }
}

// Export singleton
module.exports = { UnifiedHistory };
