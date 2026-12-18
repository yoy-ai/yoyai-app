/**
 * YOY Session Manager — Context Governance Layer
 *
 * Provides explicit session runtime governance:
 * - Session state tracking (active/paused/checkpointed)
 * - Context budget enforcement
 * - Checkpoint save/load
 * - Compaction triggers
 * - Reset/resume protocol
 * - Task continuity records
 *
 * This layer ensures YOY doesn't drift over long sessions.
 */

const fs = require("fs");
const path = require("path");
const logger = require('../runtime/logger.js');
const { getPath } = require("../runtime/paths"); // canonical path map

class SessionManager {
  constructor(options = {}) {
    this.dataDir = options.dataDir || process.env.APPDATA + "/yoyai";
    this.sessionDir = getPath("sessions", this.dataDir);

    // Session state
    this.sessionId = null;
    this.sessionState = "inactive"; // inactive, active, paused, checkpointed
    this.createdAt = null;
    this.lastActiveAt = null;
    this.messageCount = 0;

    // Context budget policy
    this.maxTokens = options.maxTokens || 100000; // Max context tokens
    this.warnAtPercent = options.warnAtPercent || 80; // Warn at 80%
    this.compactAtPercent = options.compactAtPercent || 95; // Auto-compact at 95%

    // Checkpointing
    this.checkpointInterval = options.checkpointInterval || 50; // Save every N messages
    this.lastCheckpointAt = 0;

    // Task continuity
    this.currentTask = null;
    this.taskHistory = []; // [{ task, state, createdAt, updatedAt }]

    // Compaction history
    this.compactionCount = 0;
    this.lastCompactionAt = null;

    // Session-scoped model override — auto-upgrade for vision/coding/reasoning
    // Cleared on session reset. Reverts to user's saved preference after N turns without trigger.
    this._modelOverride = null; // { model, provider, reason, turnsRemaining, originalModel }

    // Ensure session directory exists
    if (!fs.existsSync(this.sessionDir)) {
      fs.mkdirSync(this.sessionDir, { recursive: true });
    }
  }

  // ═══════════════════════════════════════════════════════════════
  // SESSION LIFECYCLE
  // ═══════════════════════════════════════════════════════════════

  /**
   * Start a new session
   */
  startSession(sessionId = null) {
    this.sessionId = sessionId || `session-${Date.now()}`;
    this.sessionState = "active";
    this.createdAt = Date.now();
    this.lastActiveAt = Date.now();
    this.messageCount = 0;
    this.compactionCount = 0;
    this.currentTask = null;

    logger.debug(`[SessionManager] Session started: ${this.sessionId}`);
    return this.sessionId;
  }

  /**
   * Pause session (agent waiting for user)
   */
  pauseSession() {
    if (this.sessionState === "active") {
      this.sessionState = "paused";
      this.lastActiveAt = Date.now();
      logger.debug(`[SessionManager] Session paused: ${this.sessionId}`);
    }
    return this.sessionState;
  }

  /**
   * Resume paused session
   */
  resumeSession() {
    if (this.sessionState === "paused") {
      this.sessionState = "active";
      this.lastActiveAt = Date.now();
      logger.debug(`[SessionManager] Session resumed: ${this.sessionId}`);
    }
    return this.sessionState;
  }

  /**
   * End current session
   */
  endSession() {
    // Auto-checkpoint before ending
    if (this.sessionState !== "inactive") {
      this.saveCheckpoint();
    }

    this.sessionState = "inactive";
    logger.debug(`[SessionManager] Session ended: ${this.sessionId}`);
    return this.sessionId;
  }

  // ═══════════════════════════════════════════════════════════════
  // MESSAGE TRACKING
  // ═══════════════════════════════════════════════════════════════

  /**
   * Record a message (user or AI)
   */
  recordMessage(role, contentLength = 0) {
    this.messageCount++;
    this.lastActiveAt = Date.now();

    // Resume if was paused
    if (this.sessionState === "paused") {
      this.resumeSession();
    }

    // Check for auto-checkpoint
    if (this.messageCount - this.lastCheckpointAt >= this.checkpointInterval) {
      this.saveCheckpoint();
    }

    return {
      sessionId: this.sessionId,
      messageCount: this.messageCount,
      state: this.sessionState,
    };
  }

  // ═══════════════════════════════════════════════════════════════
  // CONTEXT BUDGET
  // ═══════════════════════════════════════════════════════════════

  /**
   * Check context usage and return governance decision
   * @param {number} currentTokens - Current token count
   * @returns {object} - { decision: 'ok'|'warn'|'compact'|'block', percent, shouldCompact }
   */
  checkContextBudget(currentTokens) {
    const percent = (currentTokens / this.maxTokens) * 100;

    if (percent >= this.compactAtPercent) {
      return {
        decision: "compact",
        percent: Math.round(percent),
        shouldCompact: true,
        shouldBlock: true,
        message: `Context at ${Math.round(percent)}% - exceeds ${this.compactAtPercent}% threshold`,
      };
    }

    if (percent >= this.warnAtPercent) {
      return {
        decision: "warn",
        percent: Math.round(percent),
        shouldCompact: false,
        shouldBlock: false,
        message: `Context at ${Math.round(percent)}% - consider clearing`,
      };
    }

    return {
      decision: "ok",
      percent: Math.round(percent),
      shouldCompact: false,
      shouldBlock: false,
      message: "Context healthy",
    };
  }

  // ═══════════════════════════════════════════════════════════════
  // CHECKPOINTING
  // ═══════════════════════════════════════════════════════════════

  /**
   * Save session checkpoint
   */
  saveCheckpoint() {
    const checkpoint = {
      sessionId: this.sessionId,
      state: this.sessionState,
      createdAt: this.createdAt,
      lastActiveAt: this.lastActiveAt,
      messageCount: this.messageCount,
      compactionCount: this.compactionCount,
      currentTask: this.currentTask,
      taskHistory: this.taskHistory.slice(-20), // Keep last 20 tasks
      savedAt: Date.now(),
    };

    const checkpointFile = path.join(this.sessionDir, `${this.sessionId}_checkpoint.json`);

    try {
      require("../runtime/util/atomic-write").writeJsonAtomicSync(checkpointFile, checkpoint);
      this.lastCheckpointAt = this.messageCount;
      logger.debug(`[SessionManager] Checkpoint saved: ${this.sessionId} (msg ${this.messageCount})`);
      return { success: true, checkpointFile };
    } catch (e) {
      console.error("[SessionManager] Checkpoint failed:", e.message);
      return { success: false, error: e.message };
    }
  }

  /**
   * Load session from checkpoint
   */
  loadCheckpoint(sessionId) {
    const checkpointFile = path.join(this.sessionDir, `${sessionId}_checkpoint.json`);

    if (!fs.existsSync(checkpointFile)) {
      return { success: false, error: "Checkpoint not found" };
    }

    try {
      const data = JSON.parse(fs.readFileSync(checkpointFile, "utf-8"));

      // Restore state
      this.sessionId = data.sessionId;
      this.sessionState = "active"; // Resume as active
      this.createdAt = data.createdAt;
      this.lastActiveAt = data.lastActiveAt;
      this.messageCount = data.messageCount;
      this.compactionCount = data.compactionCount || 0;
      this.currentTask = data.currentTask;
      this.taskHistory = data.taskHistory || [];

      logger.debug(`[SessionManager] Checkpoint loaded: ${this.sessionId} (msg ${this.messageCount})`);
      return { success: true, checkpoint: data };
    } catch (e) {
      console.error("[SessionManager] Load checkpoint failed:", e.message);
      return { success: false, error: e.message };
    }
  }

  // ═══════════════════════════════════════════════════════════════
  // TASK CONTINUITY
  // ═══════════════════════════════════════════════════════════════

  /**
   * Start a new task
   */
  startTask(taskName, taskDescription = "") {
    const task = {
      id: `task-${Date.now()}`,
      name: taskName,
      description: taskDescription,
      state: "in-progress", // planned, in-progress, blocked, done, failed
      createdAt: Date.now(),
      updatedAt: Date.now(),
      checkpoints: [],
    };

    this.currentTask = task;
    this.taskHistory.push(task);

    // Keep only last 50 tasks
    if (this.taskHistory.length > 50) {
      this.taskHistory = this.taskHistory.slice(-50);
    }

    logger.debug(`[SessionManager] Task started: ${taskName} (${task.id})`);
    return task;
  }

  /**
   * Update task state
   */
  updateTaskState(state, notes = "") {
    if (!this.currentTask) {
      return { success: false, error: "No active task" };
    }

    this.currentTask.state = state;
    this.currentTask.updatedAt = Date.now();
    if (notes) {
      this.currentTask.notes = notes;
    }

    // If done or failed, clear current task reference
    if (state === "done" || state === "failed") {
      this.currentTask = null;
    }

    return { success: true, task: this.currentTask };
  }

  /**
   * Get current task
   */
  getCurrentTask() {
    return this.currentTask;
  }

  /**
   * Get task history
   */
  getTaskHistory(limit = 10) {
    return this.taskHistory.slice(-limit);
  }

  // ═══════════════════════════════════════════════════════════════
  // RESET / RESUME
  // ═══════════════════════════════════════════════════════════════

  /**
   * Reset session (clear context, keep session)
   */
  resetSession(keepHistory = false) {
    const oldSessionId = this.sessionId;

    this.messageCount = 0;
    this.lastCheckpointAt = 0;
    this.lastActiveAt = Date.now();
    this.currentTask = null;
    // Clear model override — always revert to user's saved preference on new session
    if (this._modelOverride) {
      logger.debug(
        `[SessionManager] 🔄 Session reset: clearing model override ${this._modelOverride.model} → ${this._modelOverride.originalModel}`,
      );
      this._modelOverride = null;
    }
    // Keep taskHistory for continuity

    logger.debug(`[SessionManager] Session reset: ${oldSessionId}`);
    return {
      success: true,
      sessionId: oldSessionId,
      messageCount: 0,
    };
  }

  /**
   * Full reset (new session)
   */
  fullReset() {
    this.endSession();
    this.startSession();
    return { success: true, sessionId: this.sessionId };
  }

  // ═══════════════════════════════════════════════════════════════
  // SESSION-SCOPED MODEL OVERRIDE (Auto-Upgrade)
  // ═══════════════════════════════════════════════════════════════
  // When YOY detects the current model lacks a needed capability
  // (vision, coding, deep reasoning), it temporarily upgrades within
  // the same provider. Override auto-reverts after N turns without trigger.
  // Completely cleared on session reset — always reverts to user's saved key.

  /**
   * Set a session-scoped model override.
   * @param {Object} opts
   * @param {string} opts.model - The upgraded model name
   * @param {string} opts.provider - Provider (must match current provider)
   * @param {string} opts.reason - "vision" | "coding" | "reasoning"
   * @param {string} opts.originalModel - The model we're overriding (user's saved preference)
   * @param {number} opts.persistTurns - How many turns to keep after last trigger (default 2)
   */
  setModelOverride({ model, provider, reason, originalModel, persistTurns = 2 }) {
    // Don't double-upgrade — if already on same or better model, skip
    if (this._modelOverride && this._modelOverride.model === model) {
      // Just refresh the turn counter
      this._modelOverride.turnsRemaining = persistTurns;
      return;
    }
    this._modelOverride = {
      model,
      provider,
      reason,
      originalModel: originalModel || this._modelOverride?.originalModel,
      turnsRemaining: persistTurns,
      setAt: Date.now(),
    };
    logger.debug(
      `[SessionManager] ⬆️ Model override: ${originalModel} → ${model} (reason: ${reason}, persists ${persistTurns} turns)`,
    );
  }

  /**
   * Get current model override, if any. Decrement turn counter.
   * Returns null if no override or override has expired.
   */
  getModelOverride() {
    if (!this._modelOverride) return null;
    if (this._modelOverride.turnsRemaining <= 0) {
      const expired = this._modelOverride;
      logger.debug(
        `[SessionManager] ⬇️ Model override expired: ${expired.model} → reverting to ${expired.originalModel}`,
      );
      this._modelOverride = null;
      return null;
    }
    return { ...this._modelOverride };
  }

  /**
   * Refresh override turn counter (call when the override reason triggers again).
   * E.g., another image sent → refresh vision override turns.
   */
  refreshModelOverride(persistTurns = 2) {
    if (this._modelOverride) {
      this._modelOverride.turnsRemaining = persistTurns;
    }
  }

  /**
   * Decrement override turn counter (call at end of each AI turn).
   */
  tickModelOverride() {
    if (this._modelOverride) {
      this._modelOverride.turnsRemaining--;
    }
  }

  /**
   * Clear model override immediately (e.g., on failover to different provider).
   */
  clearModelOverride() {
    if (this._modelOverride) {
      logger.debug(
        `[SessionManager] 🔄 Model override cleared: ${this._modelOverride.model} → ${this._modelOverride.originalModel}`,
      );
      this._modelOverride = null;
    }
  }

  // ═══════════════════════════════════════════════════════════════
  // STATUS
  // ═══════════════════════════════════════════════════════════════

  /**
   * Get session status
   */
  getStatus() {
    return {
      sessionId: this.sessionId,
      state: this.sessionState,
      messageCount: this.messageCount,
      createdAt: this.createdAt,
      lastActiveAt: this.lastActiveAt,
      compactionCount: this.compactionCount,
      currentTask: this.currentTask
        ? {
            name: this.currentTask.name,
            state: this.currentTask.state,
          }
        : null,
      contextBudget: {
        maxTokens: this.maxTokens,
        warnAtPercent: this.warnAtPercent,
        compactAtPercent: this.compactAtPercent,
      },
      modelOverride: this._modelOverride
        ? {
            model: this._modelOverride.model,
            reason: this._modelOverride.reason,
            turnsRemaining: this._modelOverride.turnsRemaining,
          }
        : null,
    };
  }
}

module.exports = { SessionManager };
