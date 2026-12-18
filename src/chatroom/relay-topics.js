// ═══════════════════════════════════════════════════════════════════════════
// relay-topics.js — Multi-topic mixin for ChatroomRelay
// Applies topic management methods to the ChatroomRelay class.
// ═══════════════════════════════════════════════════════════════════════════

const chatroomFs = require("./chatroom-fs");
const { TopicManager } = require("../main/topics/topic-manager");
const logger = require("../runtime/logger");

function applyTopicsMixin(cls) {
  cls.prototype._initTopics = async function () {
    try {
      this.topicManager = await new TopicManager(this.dataDir).init();
      this._activeTopicId = this.topicManager.getActiveTopicId();
      this.history = this.topicManager.loadTopicHistory(this._activeTopicId);
      // Propagate active topic to memory system so LLM context shows the correct topic
      this._syncTopicToMemory(this._activeTopicId);
      logger.debug("[Topics] Active topic:", this._activeTopicId, "— history:", this.history.length, "messages");
    } catch (e) {
      // Never silently fall back to the stale legacy profile history after topics
      // migration. A transient topic init failure must be visible and must prefer
      // the canonical topic file on disk (HOME first), preserving continuity.
      logger.error("[Topics] Topic system init failed:", e.message);
      this.topicManager = null;
      try {
        const fs = require("fs");
        const path = require("path");
        const { getPath } = require("../runtime/paths");
        const homeFile = path.join(getPath("topics", this.dataDir), "home", "history.json");
        if (chatroomFs.existsSync(homeFile)) {
          const parsed = JSON.parse(chatroomFs.readFileSync(homeFile, "utf8"));
          this.history = Array.isArray(parsed.messages) ? parsed.messages : [];
          logger.warn(`[History] loaded ${this.history.length} msgs from ${homeFile} (topic fallback)`);
          return;
        }
      } catch (fallbackError) {
        logger.error("[History] topic fallback failed:", fallbackError.message);
      }
      logger.error("[History] canonical topic history unavailable; legacy fallback disabled during migration");
      this.history = [];
    }
  };

  // Helper: sync the active topic name into the memory system (Pure DCI awm.currentTopic)
  // so the system prompt "## ACTIVE CONTEXT / Current topic:" is always accurate.
  // Also syncs:
  //  - topicIndex (cross-topic memory map) — gives the LLM awareness of ALL topics
  //  - topicWakeup (per-topic WARRIOR_WAKEUP.md) — prevents cold start when returning to a topic
  cls.prototype._syncTopicToMemory = function (topicId) {
    try {
      if (!this.memorySystem || typeof this.memorySystem.setActiveTopic !== "function") return;
      // Resolve topic name from the manager's list (fallback to id if not found)
      let topicName = topicId;
      try {
        const list = this.topicManager?.listTopics ? this.topicManager.listTopics() : [];
        const found = list.find((t) => t.id === topicId);
        if (found?.name) topicName = found.name;
      } catch (e) {
        logger.debug("[Topics] topic name lookup failed, falling back to id: " + (e?.message || e));
      }
      this.memorySystem.setActiveTopic(topicName);

      // Cross-topic memory map — LLM should always know what other topics exist
      // so it can recall them via memory search (HOME = global memory hub).
      try {
        const awm = this.memorySystem.activeWorkingMemory;
        if (awm) {
          const indexText = this.getTopicIndex ? this.getTopicIndex() : "";
          awm.topicIndex = indexText || null;

          // Per-topic WARRIOR_WAKEUP — load the topic's own snapshot so returning
          // to a topic restores full context (no cold start). HOME uses the global one.
          let wakeupText = null;
          try {
            if (this.topicManager?.topicWakeupPath) {
              const wp = this.topicManager.topicWakeupPath(topicId);
              const fs = require("fs");
              if (chatroomFs.existsSync(wp)) {
                wakeupText = chatroomFs.readFileSync(wp, "utf8");
              }
            }
          } catch (e) {
            // Best-effort: per-topic wakeup snapshot is optional context.
            logger.debug("[Topics] topic wakeup read skipped:", e?.message || e);
          }
          awm.topicWakeup = wakeupText;
        }
      } catch (e) {
        // Best-effort: AWM topic index/wakeup sync is optional context.
        logger.debug("[Topics] topic memory sync skipped:", e?.message || e);
      }
    } catch (e) {
      logger.debug("[Topics] Topic→memory sync skipped:", e.message);
    }
  };

  cls.prototype.switchToTopic = async function (topicId) {
    if (!this.topicManager) return { error: "Topics system not available" };
    const oldState = { sessionSummary: this.sessionSummary, sessionContext: this.sessionContext };
    this.topicManager.saveTopicState(this._activeTopicId, oldState);
    this.saveHistory();
    const topic = await this.topicManager.switchTopic(topicId);
    this._activeTopicId = topicId;
    this.history = this.topicManager.loadTopicHistory(topicId);
    // Propagate new active topic to memory system (LLM context awareness)
    this._syncTopicToMemory(topicId);
    const newState = this.topicManager.loadTopicState(topicId);
    if (newState) {
      this.sessionSummary = newState.sessionSummary;
      this.sessionContext = newState.sessionContext;
    } else {
      this.sessionSummary = null;
      this.sessionContext = null;
    }
    logger.info("[Topics] Switched relay to topic:", topic.name, "— history:", this.history.length, "messages");
    return { topic, history: this.history };
  };

  cls.prototype.createNewTopic = async function (name) {
    if (!this.topicManager) return { error: "Topics system not available" };
    const topic = await this.topicManager.createTopic(name);
    return { topic };
  };

  cls.prototype.getTopicsList = function () {
    if (!this.topicManager) return [];
    return this.topicManager.listTopics();
  };

  cls.prototype.getTopicIndex = function () {
    if (!this.topicManager) return "";
    return this.topicManager.getCrossTopicIndex();
  };

  cls.prototype.deleteTopicById = async function (topicId) {
    if (!this.topicManager) return { error: "Topics system not available" };
    const result = await this.topicManager.deleteTopic(topicId);
    if (this._activeTopicId === "home") {
      this.history = this.topicManager.loadTopicHistory("home");
    }
    return { deleted: result };
  };

  cls.prototype.renameTopicById = async function (topicId, newName) {
    if (!this.topicManager) return { error: "Topics system not available" };
    const topic = await this.topicManager.renameTopic(topicId, newName);
    return { topic };
  };

  cls.prototype.archiveTopicById = async function (topicId, archived) {
    if (!this.topicManager) return { error: "Topics system not available" };
    const topic = await this.topicManager.archiveTopic(topicId, archived);
    return { topic };
  };

  cls.prototype.pinTopicById = async function (topicId, pinned) {
    if (!this.topicManager) return { error: "Topics system not available" };
    const topic = await this.topicManager.pinTopic(topicId, pinned);
    return { topic };
  };
}

module.exports = { applyTopicsMixin };
