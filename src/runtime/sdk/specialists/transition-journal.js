/**
 * transition-journal.js — NeuroMap Phase 5: Preplay + Transition Journal
 *
 * Purpose: Anticipate changes before they happen. Maintain narrative continuity
 * across life transitions.
 *
 * Architecture:
 *   - Preplay: LLM-based temporal statement extraction (always on, no keyword gate)
 *   - Journal: JSONL append-only (crash-safe, one entry per line)
 *   - Check-in: Periodic scan for overdue transitions → notify user
 *   - Startup: Resume pending transitions, flag stale ones
 *
 * No regex for detection — LLM extraction is multilanguage-safe by design.
 * Uses GenerativeService API (cloud LLM via provider cascade).
 */

const fs = require("fs");
const path = require("path");
const logger = require("../../logger.js");
const { memoryEventBus, Events } = require("../memory-event-bus");

// ── Constants ───────────────────────────────────────────────────────────────
const JOURNAL_FILE = "transition-journal.jsonl";
const MAX_JOURNAL_SIZE = 500; // entries before compaction
const COMPACTION_KEEP = 200; // keep last N after compaction
const CHECKIN_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours
const OVERDUE_THRESHOLD_MS = 7 * 24 * 60 * 60 * 1000; // 7 days = overdue
const PREPLAY_MIN_CHARS = 60; // skip short messages

// ── Entry Types ─────────────────────────────────────────────────────────────
const EntryType = Object.freeze({
  ANTICIPATED: "anticipated", // LLM detected future change
  DETECTED: "detected", // Environmental probe confirmed
  MANUAL: "manual", // User explicitly stated
  CASCADE_COMPLETE: "cascade_complete", // Cascade propagated the change
  EXPIRED: "expired", // Transition no longer relevant
  CONFIRMED: "confirmed", // User confirmed the transition happened
});

// ── Status ──────────────────────────────────────────────────────────────────
const Status = Object.freeze({
  PENDING: "pending", // Anticipated but not yet happened
  ACTIVE: "active", // Currently transitioning
  COMPLETE: "complete", // Transition finished
  EXPIRED: "expired", // No longer relevant
});

class TransitionJournal {
  /**
   * @param {string} userDataPath — path to user data directory
   * @param {object} generativeService — API-based GenerativeService instance
   */
  constructor(userDataPath, generativeService) {
    this._userDataPath = userDataPath;
    this._generativeService = generativeService;
    this._journalPath = path.join(userDataPath, JOURNAL_FILE);
    this._entries = [];
    this._checkinTimer = null;
    this._preplayQueue = [];
    this._preplayProcessing = false;
    this._loaded = false;
    this._stats = {
      totalEntries: 0,
      anticipated: 0,
      detected: 0,
      confirmed: 0,
      expired: 0,
      preplayCalls: 0,
      preplayExtractions: 0,
    };
    // Bounded trail for swallowed preplay kicks (site + message, 200-char cap).
    this._swallowedCount = 0;
    this._swallowedLast = "";
  }

  // ── Lifecycle ───────────────────────────────────────────────────────────

  /**
   * Load journal from disk, run startup scan, start periodic check-in.
   * @returns {{ pending: number, overdue: number, loaded: number }}
   */
  init() {
    this._load();
    this._runStartupScan();
    this._startCheckinCycle();
    this._loaded = true;

    // Subscribe to cascade events — auto-complete transitions
    if (memoryEventBus) {
      memoryEventBus.on(Events.CASCADE_TRIGGERED, (data) => {
        this._onCascadeComplete(data);
      });
    }

    const pending = this._entries.filter((e) => e.status === Status.PENDING).length;
    const overdue = this._entries.filter(
      (e) => e.status === Status.PENDING && Date.now() - e.timestamp > OVERDUE_THRESHOLD_MS,
    ).length;

    logger.debug(`[TransitionJournal] Loaded ${this._entries.length} entries — ${pending} pending, ${overdue} overdue`);

    return { pending, overdue, loaded: this._entries.length };
  }

  /** Stop periodic check-in timer. */
  shutdown() {
    if (this._checkinTimer) {
      clearInterval(this._checkinTimer);
      this._checkinTimer = null;
    }
    // Flush any remaining preplay queue
    if (this._preplayQueue.length > 0) {
      this._kickPreplayQueue("shutdown-flush");
    }
  }

  // ── Preplay (Anticipation) ─────────────────────────────────────────────

  /**
   * Queue a user message for preplay analysis.
   * The LLM extracts temporal statements (future plans, upcoming changes).
   * Always runs — no keyword gate. Multilanguage safe.
   *
   * @param {string} userMessage — the user's message text
   * @param {object} context — optional context { conversationId, turnNumber }
   */
  queuePreplay(userMessage, context = {}) {
    if (!userMessage || userMessage.length < PREPLAY_MIN_CHARS) return;
    this._preplayQueue.push({ text: userMessage, context, queuedAt: Date.now() });
    this._kickPreplayQueue("queuePreplay");
  }

  /**
   * Single owner for the fire-and-forget preplay kick.
   * Both call sites used to hand-copy a bare empty promise-swallow, so an LLM
   * outage or malformed entry left no trail at all. Bounded to 200 chars, never throws,
   * never blocks the caller — preplay stays best-effort.
   * @private
   */
  _kickPreplayQueue(site) {
    this._processPreplayQueue().catch((e) => {
      this._swallowedCount++;
      this._swallowedLast = (site + ": " + ((e && e.message) || e || "")).slice(0, 200);
      logger.debug("[TransitionJournal] preplay swallowed:", this._swallowedLast);
    });
  }

  /**
   * Process queued messages through LLM for temporal extraction.
   * Runs one at a time to avoid overloading the generative service.
   */
  async _processPreplayQueue() {
    if (this._preplayProcessing || !this._generativeService || !this._generativeService.isReady) {
      return;
    }
    this._preplayProcessing = true;

    try {
      while (this._preplayQueue.length > 0) {
        const item = this._preplayQueue.shift();
        await this._extractTemporalStatements(item.text, item.context);
        // Small delay between LLM calls
        await new Promise((r) => setTimeout(r, 200));
      }
    } finally {
      this._preplayProcessing = false;
    }
  }

  /**
   * Use local LLM to extract temporal/future statements from a message.
   * Returns array of anticipated changes.
   * @private
   */
  async _extractTemporalStatements(text, context = {}) {
    this._stats.preplayCalls++;

    try {
      const prompt = `/no_think
Extract any FUTURE plans, upcoming changes, or temporal statements from this message.
Return ONLY a JSON array of objects. Each object: {"what": "description", "when": "timeframe or null", "subsystems": ["affected areas"]}
If no future plans found, return: []
Message: "${text.slice(0, 500)}"`;

      const result = await this._generativeService.summarise(text, {
        instruction: prompt,
        maxTokens: 128,
      });

      if (!result) return;

      this._stats.preplayExtractions++;

      // Parse LLM output — try to extract JSON array
      const jsonMatch = result.match(/\[[\s\S]*?\]/);
      if (!jsonMatch) return;

      const statements = JSON.parse(jsonMatch[0]);
      if (!Array.isArray(statements)) return;

      for (const stmt of statements) {
        if (!stmt.what || typeof stmt.what !== "string") continue;
        // Deduplicate — don't re-add similar anticipated transitions
        const isDuplicate = this._entries.some(
          (e) =>
            e.type === EntryType.ANTICIPATED &&
            e.status === Status.PENDING &&
            this._similarity(e.content, stmt.what) > 0.7,
        );
        if (isDuplicate) continue;

        this.addEntry({
          type: EntryType.ANTICIPATED,
          content: stmt.what,
          timeframe: stmt.when || null,
          affectedSubsystems: Array.isArray(stmt.subsystems) ? stmt.subsystems : [],
          source: "preplay",
          status: Status.PENDING,
        });
      }
    } catch (e) {
      // Non-fatal — preplay is best-effort
      logger.debug("[TransitionJournal] Preplay extraction error (non-fatal):", e.message);
    }
  }

  // ── Journal Operations ─────────────────────────────────────────────────

  /**
   * Add a new entry to the journal.
   * @param {object} entry — { type, content, timeframe?, affectedSubsystems?, source?, status? }
   * @returns {object} the created entry
   */
  addEntry(entry) {
    const record = {
      id: `tj_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      timestamp: Date.now(),
      type: entry.type || EntryType.MANUAL,
      content: entry.content || "",
      timeframe: entry.timeframe || null,
      affectedSubsystems: entry.affectedSubsystems || [],
      source: entry.source || "unknown",
      status: entry.status || Status.PENDING,
      metadata: entry.metadata || {},
    };

    this._entries.push(record);
    this._appendToFile(record);
    this._updateStats(record);
    this._maybeCompact();

    // Emit event
    if (memoryEventBus) {
      memoryEventBus.emit(Events.MEMORY_UPDATED, {
        source: "transition-journal",
        action: "entry-added",
        entryType: record.type,
        content: record.content.slice(0, 100),
      });
    }

    return record;
  }

  /**
   * Mark a transition as confirmed (user said it happened).
   * @param {string} entryId — the entry ID to confirm
   */
  confirmEntry(entryId) {
    const entry = this._entries.find((e) => e.id === entryId);
    if (!entry) return null;

    entry.status = Status.COMPLETE;
    entry.confirmedAt = Date.now();
    this._rewriteFile();

    if (memoryEventBus) {
      memoryEventBus.emit(Events.MEMORY_UPDATED, {
        source: "transition-journal",
        action: "entry-confirmed",
        entryType: entry.type,
        content: entry.content.slice(0, 100),
      });
    }

    return entry;
  }

  /**
   * Get all pending transitions, sorted by age (oldest first).
   * @returns {Array}
   */
  getPending() {
    return this._entries.filter((e) => e.status === Status.PENDING).sort((a, b) => a.timestamp - b.timestamp);
  }

  /**
   * Get overdue transitions (pending for > 7 days).
   * @returns {Array}
   */
  getOverdue() {
    const cutoff = Date.now() - OVERDUE_THRESHOLD_MS;
    return this._entries.filter((e) => e.status === Status.PENDING && e.timestamp < cutoff);
  }

  /**
   * Get check-in message — a user-friendly summary of pending/overdue transitions.
   * Used by the AI to naturally follow up with the user.
   * @returns {string|null}
   */
  getCheckinMessage() {
    const overdue = this.getOverdue();
    const pending = this.getPending();

    if (overdue.length > 0) {
      const items = overdue
        .slice(0, 3)
        .map((e) => {
          const daysAgo = Math.round((Date.now() - e.timestamp) / (24 * 60 * 60 * 1000));
          return `"${e.content}" (${daysAgo} days ago)`;
        })
        .join(", ");
      return `It's been a while since we discussed: ${items}. Should I update the status?`;
    }

    if (pending.length > 0) {
      const newest = pending[pending.length - 1];
      return `Reminder: "${newest.content}" is still pending. Any update?`;
    }

    return null;
  }

  /**
   * Format journal summary for context injection / rehydration.
   * @param {number} maxEntries — max entries to include
   * @returns {object}
   */
  formatForContext(maxEntries = 10) {
    const pending = this.getPending().slice(0, maxEntries);
    const recent = this._entries.filter((e) => e.status !== Status.EXPIRED).slice(-maxEntries);

    return {
      pendingTransitions: pending.map((e) => ({
        what: e.content,
        when: e.timeframe,
        status: e.status,
        daysAgo: Math.round((Date.now() - e.timestamp) / (24 * 60 * 60 * 1000)),
        subsystems: e.affectedSubsystems,
      })),
      recentTransitions: recent.map((e) => ({
        what: e.content,
        type: e.type,
        status: e.status,
      })),
      totalPending: this._entries.filter((e) => e.status === Status.PENDING).length,
      totalOverdue: this.getOverdue().length,
    };
  }

  // ── Cascade Integration ────────────────────────────────────────────────

  /** Called when a cascade completes — auto-complete matching transitions. */
  _onCascadeComplete(data) {
    if (!data?.key) return;

    // Find pending transitions that match the cascade key
    const matching = this._entries.filter(
      (e) =>
        e.status === Status.PENDING &&
        (e.content.toLowerCase().includes(data.key.toLowerCase()) ||
          (e.affectedSubsystems || []).some((s) => data.key.toLowerCase().includes(s.toLowerCase()))),
    );

    for (const entry of matching) {
      entry.status = Status.COMPLETE;
      entry.cascadeCompletedAt = Date.now();
      entry.cascadeMode = data.mode || "unknown";
    }

    if (matching.length > 0) {
      this._rewriteFile();
      logger.debug(`[TransitionJournal] Auto-completed ${matching.length} transitions via cascade`);
    }
  }

  // ── Internal ───────────────────────────────────────────────────────────

  /** Load journal from JSONL file. */
  _load() {
    try {
      if (!fs.existsSync(this._journalPath)) {
        this._entries = [];
        return;
      }
      const raw = fs.readFileSync(this._journalPath, "utf8").trim();
      if (!raw) {
        this._entries = [];
        return;
      }
      this._entries = raw
        .split("\n")
        .filter((line) => line.trim())
        .map((line) => {
          try {
            return JSON.parse(line);
          } catch {
            return null;
          }
        })
        .filter(Boolean);
    } catch (e) {
      logger.debug("[TransitionJournal] Load error (starting fresh):", e.message);
      this._entries = [];
    }
  }

  /** Append a single entry to the JSONL file. Crash-safe (one line). */
  _appendToFile(entry) {
    try {
      const dir = path.dirname(this._journalPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(this._journalPath, JSON.stringify(entry) + "\n", "utf8");
    } catch (e) {
      logger.debug("[TransitionJournal] Append error:", e.message);
    }
  }

  /** Rewrite entire journal file (used after status updates). */
  _rewriteFile() {
    try {
      const dir = path.dirname(this._journalPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      const lines = this._entries.map((e) => JSON.stringify(e)).join("\n") + "\n";
      fs.writeFileSync(this._journalPath, lines, "utf8");
    } catch (e) {
      logger.debug("[TransitionJournal] Rewrite error:", e.message);
    }
  }

  /** Compact journal if it exceeds MAX_JOURNAL_SIZE entries. */
  _maybeCompact() {
    if (this._entries.length <= MAX_JOURNAL_SIZE) return;

    // Keep: all non-expired + last COMPACTION_KEEP expired
    const active = this._entries.filter((e) => e.status !== Status.EXPIRED);
    const expired = this._entries.filter((e) => e.status === Status.EXPIRED).slice(-COMPACTION_KEEP);

    this._entries = [...active, ...expired].sort((a, b) => a.timestamp - b.timestamp);
    this._rewriteFile();
    logger.debug(`[TransitionJournal] Compacted: ${active.length} active + ${expired.length} expired`);
  }

  /** Update internal stats counter. */
  _updateStats(entry) {
    this._stats.totalEntries++;
    if (entry.type === EntryType.ANTICIPATED) this._stats.anticipated++;
    if (entry.type === EntryType.DETECTED) this._stats.detected++;
    if (entry.type === EntryType.CONFIRMED) this._stats.confirmed++;
    if (entry.type === EntryType.EXPIRED) this._stats.expired++;
  }

  /** Startup scan — check pending transitions, expire stale ones. */
  _runStartupScan() {
    const staleThreshold = Date.now() - 90 * 24 * 60 * 60 * 1000; // 90 days
    let expiredCount = 0;

    for (const entry of this._entries) {
      if (entry.status === Status.PENDING && entry.timestamp < staleThreshold) {
        entry.status = Status.EXPIRED;
        entry.expiredReason = "stale-on-startup";
        expiredCount++;
      }
    }

    if (expiredCount > 0) {
      this._rewriteFile();
      logger.debug(`[TransitionJournal] Startup: expired ${expiredCount} stale transitions`);
    }
  }

  /** Start periodic check-in cycle. */
  _startCheckinCycle() {
    if (this._checkinTimer) clearInterval(this._checkinTimer);

    this._checkinTimer = setInterval(() => {
      this._periodicCheckin();
    }, CHECKIN_INTERVAL_MS);

    // Don't block process exit
    if (this._checkinTimer.unref) this._checkinTimer.unref();
  }

  /** Periodic check — expire old entries, emit check-in if needed. */
  _periodicCheckin() {
    const overdue = this.getOverdue();
    if (overdue.length > 0 && memoryEventBus) {
      memoryEventBus.emit(Events.MEMORY_UPDATED, {
        source: "transition-journal",
        action: "checkin-overdue",
        overdueCount: overdue.length,
        oldestDays: Math.round((Date.now() - overdue[0].timestamp) / (24 * 60 * 60 * 1000)),
      });
    }
  }

  /**
   * Simple text similarity (Jaccard on words).
   * Used for deduplication — not for semantic matching.
   * @private
   */
  _similarity(a, b) {
    const wordsA = new Set(a.toLowerCase().split(/\s+/));
    const wordsB = new Set(b.toLowerCase().split(/\s+/));
    const intersection = new Set([...wordsA].filter((x) => wordsB.has(x)));
    const union = new Set([...wordsA, ...wordsB]);
    return union.size === 0 ? 0 : intersection.size / union.size;
  }

  // ── Diagnostics ────────────────────────────────────────────────────────

  getStats() {
    return {
      ...this._stats,
      currentEntries: this._entries.length,
      pending: this._entries.filter((e) => e.status === Status.PENDING).length,
      overdue: this.getOverdue().length,
      queueSize: this._preplayQueue.length,
      loaded: this._loaded,
    };
  }

  getRecentEntries(n = 10) {
    return this._entries.slice(-n);
  }
}

module.exports = { TransitionJournal, Status };
