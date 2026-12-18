/**
 * memory-event-bus.js — Central nervous system for YOY NeuroMap
 *
 * Provides a typed event bus that connects all memory subsystems.
 * Any module can emit events; any module can subscribe.
 *
 * Events:
 *   memory:updated   — a memory entry was created/modified/deleted
 *   knowledge:updated — a knowledge base document was indexed/removed
 *   mission:changed   — mission tracker state changed (created/completed/paused)
 *   fact:contradicted — a known fact was contradicted by new information
 *   fact:verified     — a fact was confirmed by external evidence
 *   probe:environment — environmental context changed (time, location, network)
 *   cascade:triggered — a cascade update is in progress
 *   epoch:advanced    — memory epoch counter incremented (invalidates caches)
 *
 * The epoch counter is the KEY innovation:
 *   - Every mutation to memory/knowledge/missions advances the epoch
 *   - The prompt cache includes the epoch in its key → auto-invalidates
 *   - No more stale facts sitting in the prompt for 3 minutes
 */

const { EventEmitter } = require("events");

// ── Event types (enum-like, prevents typos) ─────────────────────────────────
const Events = Object.freeze({
  MEMORY_UPDATED: "memory:updated",
  KNOWLEDGE_UPDATED: "knowledge:updated",
  MISSION_CHANGED: "mission:changed",
  FACT_CONTRADICTED: "fact:contradicted",
  FACT_VERIFIED: "fact:verified",
  PROBE_ENVIRONMENT: "probe:environment",
  CASCADE_TRIGGERED: "cascade:triggered",
  EPOCH_ADVANCED: "epoch:advanced",
  TRANSITION_ANTICIPATED: "transition:anticipated",
  TRANSITION_CONFIRMED: "transition:confirmed",
  TRANSITION_OVERDUE: "transition:overdue",
});

class MemoryEventBus {
  constructor() {
    this._emitter = new EventEmitter();
    this._emitter.setMaxListeners(50); // many subscribers expected
    this._epoch = 0;
    this._history = []; // last 100 events for debugging
    this._listeners = new Map(); // track subscriber counts by event
    this._paused = false;
  }

  // ── Epoch management ───────────────────────────────────────────────────

  /** Current epoch value. Include this in cache keys for auto-invalidation. */
  get epoch() {
    return this._epoch;
  }

  /** Advance epoch — called automatically on mutations, or manually. */
  advanceEpoch(source = "unknown") {
    this._epoch++;
    this._recordEvent(Events.EPOCH_ADVANCED, { epoch: this._epoch, source });
    // Emit after recording so subscribers see the new epoch
    this._emitter.emit(Events.EPOCH_ADVANCED, {
      epoch: this._epoch,
      source,
      timestamp: Date.now(),
    });
  }

  // ── Core emit/subscribe ────────────────────────────────────────────────

  /**
   * Emit an event and advance epoch if it's a mutation event.
   * @param {string} event  — one of Events.*
   * @param {object} data   — event payload
   */
  emit(event, data = {}) {
    if (this._paused) return;
    const payload = { ...data, timestamp: Date.now(), epoch: this._epoch };
    this._recordEvent(event, payload);

    // Auto-advance epoch on mutation events
    const mutationEvents = [
      Events.MEMORY_UPDATED,
      Events.KNOWLEDGE_UPDATED,
      Events.MISSION_CHANGED,
      Events.FACT_CONTRADICTED,
    ];
    if (mutationEvents.includes(event)) {
      this._epoch++;
      payload.epoch = this._epoch;
    }

    this._emitter.emit(event, payload);
  }

  /**
   * Subscribe to an event.
   * @param {string}   event    — one of Events.*
   * @param {function} handler  — callback(payload)
   * @returns {function} unsubscribe function
   */
  on(event, handler) {
    this._emitter.on(event, handler);
    // Track subscriber
    const count = this._listeners.get(event) || 0;
    this._listeners.set(event, count + 1);
    // Return unsubscribe function
    return () => {
      this._emitter.off(event, handler);
      const c = this._listeners.get(event) || 0;
      this._listeners.set(event, Math.max(0, c - 1));
    };
  }

  /**
   * Subscribe to an event — once only.
   * @param {string}   event    — one of Events.*
   * @param {function} handler  — callback(payload)
   */
  once(event, handler) {
    this._emitter.once(event, handler);
  }

  // ── Batch operations ───────────────────────────────────────────────────

  /**
   * Emit multiple events, advancing epoch once at the end.
   * Use for cascade updates where multiple subsystems change together.
   * @param {Array<{event: string, data: object}>} events
   */
  emitBatch(events) {
    if (this._paused || !events.length) return;
    for (const { event, data } of events) {
      const payload = { ...data, timestamp: Date.now(), epoch: this._epoch };
      this._recordEvent(event, payload);
      this._emitter.emit(event, payload);
    }
    // Single epoch advance for the whole batch
    this._epoch++;
    this._emitter.emit(Events.EPOCH_ADVANCED, {
      epoch: this._epoch,
      source: "batch",
      timestamp: Date.now(),
    });
  }

  // ── Pause/resume (for bulk operations) ─────────────────────────────────

  /** Pause all events. Use during bulk import/restore. */
  pause() {
    this._paused = true;
  }

  /** Resume events. Optionally advance epoch after bulk operation. */
  resume(advanceEpoch = true) {
    this._paused = false;
    if (advanceEpoch) {
      this.advanceEpoch("resume-after-bulk");
    }
  }

  // ── Diagnostics ────────────────────────────────────────────────────────

  /** Get recent event history (last N events). */
  getHistory(lastN = 20) {
    return this._history.slice(-lastN);
  }

  /** Get subscriber counts by event type. */
  getSubscriberStats() {
    const stats = {};
    for (const [event, count] of this._listeners) {
      stats[event] = count;
    }
    return stats;
  }

  /**
   * Full diagnostic dump.
   *
   * FIX (DEEP-177): EventEmitter.listenerCount() requires an event name —
   * calling it with no argument returns `undefined` on every Node version,
   * so `emitterListenerCount` was ALWAYS undefined and the field was useless
   * for leak detection. Sum the real counts across all registered events.
   */
  diagnostics() {
    let emitterListenerCount = 0;
    try {
      for (const name of this._emitter.eventNames()) {
        emitterListenerCount += this._emitter.listenerCount(name);
      }
    } catch (_) {
      emitterListenerCount = "N/A";
      console.debug("[MemoryEventBus] stats listenerCount failed:", _ && _.message);
    }
    return {
      epoch: this._epoch,
      paused: this._paused,
      historySize: this._history.length,
      subscribers: this.getSubscriberStats(),
      emitterListenerCount,
    };
  }

  // ── Internal ───────────────────────────────────────────────────────────

  _recordEvent(event, payload) {
    this._history.push({ event, ...payload });
    // Keep only last 100 events
    if (this._history.length > 100) {
      this._history = this._history.slice(-100);
    }
  }
}

// ── Singleton ─────────────────────────────────────────────────────────────
const memoryEventBus = new MemoryEventBus();

module.exports = {
  memoryEventBus,
  Events,
};
