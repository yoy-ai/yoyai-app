/**
 * SessionContextManager.js
 * Manages session state and context across conversations
 * Part of Phase 3: Cross-Conversation Continuity
 * Author: Brian Lee
 * Fix: Charles Hill — removed unused memorySystem param; pure in-memory session tracking
 */

class SessionContextManager {
  constructor(dataDir, memoryMetadata = null) {
    this.dataDir = dataDir;
    this.memoryMetadata = memoryMetadata;
    this.currentSession = null;
    this.sessionHistory = [];
  }

  startSession(sessionId = null) {
    this.currentSession = {
      id: sessionId || `session_${Date.now()}`,
      startTime: new Date().toISOString(),
      messages: [],
      context: {},
      milestones: [],
      activeProjects: [],
    };
    return this.currentSession;
  }

  addMessage(role, content, metadata = {}) {
    if (!this.currentSession) this.startSession();
    this.currentSession.messages.push({
      role,
      content,
      timestamp: new Date().toISOString(),
      metadata,
    });
  }

  setContext(key, value) {
    if (!this.currentSession) this.startSession();
    this.currentSession.context[key] = value;
  }

  addMilestone(milestone) {
    if (!this.currentSession) this.startSession();
    this.currentSession.milestones.push({
      ...milestone,
      timestamp: new Date().toISOString(),
    });
  }

  endSession() {
    if (!this.currentSession) return null;
    const session = { ...this.currentSession, endTime: new Date().toISOString() };
    this.sessionHistory.push(session);
    this.currentSession = null;
    return session;
  }

  getCurrentSession() {
    return this.currentSession;
  }

  getSessionHistory() {
    return this.sessionHistory;
  }
}

module.exports = SessionContextManager;
