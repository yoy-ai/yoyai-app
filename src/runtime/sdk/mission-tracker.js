/**
 * mission-tracker.js — Mission lifecycle management for YOY SCM v2
 * Tracks active tasks, key decisions, and pending actions across a conversation.
 */

const MISSION_MATCH_THRESHOLD = 0.6;
const OFF_TOPIC_LIMIT = 5;
const PRIORITIES = { P0: 'P0', P1: 'P1', P2: 'P2', P3: 'P3' };
const STATUSES = { ACTIVE: 'active', COMPLETED: 'completed', PAUSED: 'paused' };

let _idCounter = 0;

class Mission {
  constructor(title, description = '', options = {}) {
    this.id = `mission_${++_idCounter}_${Date.now()}`;
    this.title = title;
    this.description = description;
    this.priority = options.priority || PRIORITIES.P1;
    this.status = STATUSES.ACTIVE;
    this.keyDecisions = [];
    this.pendingActions = [];
    this.createdAt = Date.now();
    this.updatedAt = Date.now();
  }

  toJSON() {
    return {
      id: this.id,
      title: this.title,
      description: this.description,
      priority: this.priority,
      status: this.status,
      keyDecisions: this.keyDecisions,
      pendingActions: [...this.pendingActions],
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
    };
  }
}

class MissionTracker {
  constructor() {
    this._missions = [];
    this._active = null;
  }

  get active() {
    return this._active;
  }

  get all() {
    return [...this._missions];
  }

  get open() {
    return this._missions.filter((m) => m.status !== STATUSES.COMPLETED);
  }

  async createMission(title, description = '', options = {}) {
    const mission = new Mission(title, description, options);
    this._missions.push(mission);
    this._active = mission;
    this._prune();
    return mission;
  }

  setActive(id) {
    const mission = this._missions.find((m) => m.id === id);
    if (!mission) return false;
    this._active = mission;
    mission.updatedAt = Date.now();
    return true;
  }

  completeMission(id) {
    const mission = this._missions.find((m) => m.id === id);
    if (!mission) return false;
    mission.status = STATUSES.COMPLETED;
    mission.updatedAt = Date.now();
    if (this._active && this._active.id === id) {
      this._active = null;
    }
    return true;
  }

  addDecision(text, importance = 0.5) {
    if (!this._active) return;
    this._active.keyDecisions.push({ text, importance });
    this._active.updatedAt = Date.now();
  }

  addPendingAction(action) {
    if (!this._active) return;
    if (this._active.pendingActions.includes(action)) return;
    this._active.pendingActions.push(action);
    this._active.updatedAt = Date.now();
  }

  completePendingAction(action) {
    if (!this._active) return;
    const idx = this._active.pendingActions.indexOf(action);
    if (idx >= 0) {
      this._active.pendingActions.splice(idx, 1);
      this._active.updatedAt = Date.now();
    }
  }

  serialize() {
    return this._missions.map((m) => m.toJSON());
  }

  async restoreFromSession(data) {
    if (!Array.isArray(data)) return;
    this._missions = [];
    this._active = null;
    for (const mData of data) {
      const mission = new Mission(mData.title, mData.description || '', {
        priority: mData.priority,
      });
      mission.id = mData.id;
      mission.status = mData.status || STATUSES.ACTIVE;
      mission.keyDecisions = mData.keyDecisions || [];
      mission.pendingActions = mData.pendingActions || [];
      mission.createdAt = mData.createdAt || Date.now();
      mission.updatedAt = mData.updatedAt || Date.now();
      this._missions.push(mission);
      if (mission.status === STATUSES.ACTIVE && !this._active) {
        this._active = mission;
      }
    }
  }

  _prune() {
    if (this._missions.length < 15) return;
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    this._missions = this._missions.filter(
      (m) => m.status !== STATUSES.COMPLETED || m.updatedAt > cutoff
    );
  }

  formatSummary() {
    if (!this._active && this.open.length === 0) {
      return 'No active missions.';
    }
    const active = this._active ? `Active: ${this._active.title}` : 'No active mission';
    const total = this._missions.length;
    const openCount = this.open.length;
    return `${active} (${openCount} open / ${total} total)`;
  }

  formatForContext(budget = 3000) {
    if (!this._active) return '';
    const m = this._active;
    const lines = [`## Mission: ${m.title} [${m.priority}]`];
    if (m.description) lines.push(`> ${m.description}`);
    if (m.keyDecisions.length > 0) {
      lines.push('### Key Decisions:');
      for (const d of m.keyDecisions) {
        lines.push(`- ${d.text} (importance: ${d.importance})`);
      }
    }
    if (m.pendingActions.length > 0) {
      lines.push('### Pending:');
      for (const a of m.pendingActions) {
        lines.push(`- [ ] ${a}`);
      }
    }
    const text = lines.join('\n');
    const maxChars = budget;
    if (text.length > maxChars) {
      return text.slice(0, maxChars) + '\n... (truncated)';
    }
    return text;
  }
}

const missionTracker = new MissionTracker();

module.exports = {
  MissionTracker,
  Mission,
  missionTracker,
  MISSION_MATCH_THRESHOLD,
  OFF_TOPIC_LIMIT,
  PRIORITIES,
  STATUSES,
};
